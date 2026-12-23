// Deterministic incident grouping.
//
// Every fault event is assigned to exactly one group by a fixed precedence:
//   1. nccl_straggler     - NCCL hang / timeout events sharing a job id
//   2. ib_leaf_flap       - InfiniBand flaps / link-downs sharing a leaf switch
//   3. xid_pattern        - XID 79 / 63 / 48 (and other XID / ECC faults) on one node,
//                           merged across nodes of the same rack when 2+ nodes show the same code
//   4. rack_thermal_power - thermal / power anomalies, merged per rack when 2+ nodes are involved
//   5. node_fault         - job failures and anything else, per node
// Info-level events, drains, job starts and recoveries are context, not faults.
//
// Output order depends only on the data, never on input order or wall-clock time.

import type {
  BlastRadius,
  ClusterNode,
  ConfidenceSignal,
  GroupingRule,
  Incident,
  IncidentRecord,
  IncidentSeverity,
  TelemetryEvent,
} from './types'

export const XID_PATTERN_CODES = [79, 63, 48]

export const SLA: Record<IncidentSeverity, { ack_minutes: number; resolve_hours: number }> = {
  P1: { ack_minutes: 15, resolve_hours: 4 },
  P2: { ack_minutes: 60, resolve_hours: 24 },
  P3: { ack_minutes: 480, resolve_hours: 72 },
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export function sortEvents(events: TelemetryEvent[]): TelemetryEvent[] {
  return [...events].sort((a, b) => byText(a.occurred_at, b.occurred_at) || byText(a.id, b.id))
}

export function isFaultEvent(e: TelemetryEvent): boolean {
  if (e.kind === 'drain' || e.kind === 'job_start' || e.kind === 'recovered') return false
  if (e.kind === 'ecc' && e.severity === 'info') return false
  if (e.kind === 'thermal' && e.severity === 'info') return false
  return e.severity !== 'info' || e.kind === 'nccl_hang' || e.kind === 'xid'
}

interface Group {
  key: string
  rule: GroupingRule
  events: TelemetryEvent[]
}

export function groupFaults(nodes: ClusterNode[], events: TelemetryEvent[]): Group[] {
  const nodeById = new Map(nodes.map((n) => [n.id, n]))
  const sorted = sortEvents(events).filter((e) => isFaultEvent(e) && nodeById.has(e.node_id))
  const claimed = new Set<string>()
  const groups: Group[] = []

  const collect = (pred: (e: TelemetryEvent) => boolean) =>
    sorted.filter((e) => !claimed.has(e.id) && pred(e))
  const bucket = (list: TelemetryEvent[], keyOf: (e: TelemetryEvent) => string) => {
    const m = new Map<string, TelemetryEvent[]>()
    for (const e of list) {
      const k = keyOf(e)
      if (!m.has(k)) m.set(k, [])
      m.get(k)!.push(e)
    }
    return [...m.entries()].sort((a, b) => byText(a[0], b[0]))
  }
  const emit = (key: string, rule: GroupingRule, evs: TelemetryEvent[]) => {
    evs.forEach((e) => claimed.add(e.id))
    groups.push({ key, rule, events: evs })
  }

  // 1. NCCL stragglers by job.
  for (const [job, evs] of bucket(collect((e) => e.kind === 'nccl_hang'), (e) => e.job_id ?? nodeById.get(e.node_id)!.job_id ?? 'unknown-job')) {
    emit(`nccl:${job}`, 'nccl_straggler', evs)
  }

  // 2. InfiniBand leaf flaps by leaf switch.
  for (const [leaf, evs] of bucket(
    collect((e) => e.kind === 'ib_flap' || e.kind === 'ib_link_down'),
    (e) => e.ib_leaf ?? nodeById.get(e.node_id)!.ib_leaf,
  )) {
    emit(`ib:${leaf}`, 'ib_leaf_flap', evs)
  }

  // 3. XID / ECC hardware faults by code, merged per rack when 2+ nodes share the code.
  const xidEvents = collect((e) => e.kind === 'xid' || e.kind === 'ecc')
  // An ECC event without an XID code joins the XID code already seen on the same node
  // (e.g. "uncorrectable ECC pending remap" follows XID 63 row remapping).
  const nodeCodes = new Map<string, string>()
  for (const e of xidEvents) if (e.kind === 'xid' && e.xid_code != null && !nodeCodes.has(e.node_id)) nodeCodes.set(e.node_id, String(e.xid_code))
  const codeOf = (e: TelemetryEvent) =>
    e.xid_code != null ? String(e.xid_code) : e.kind === 'ecc' ? (nodeCodes.get(e.node_id) ?? 'ecc') : 'unknown'
  for (const [code, evs] of bucket(xidEvents, codeOf)) {
    const byRack = bucket(evs, (e) => nodeById.get(e.node_id)!.rack)
    for (const [rack, rackEvs] of byRack) {
      const rackNodes = new Set(rackEvs.map((e) => e.node_id))
      if (rackNodes.size >= 2) {
        emit(`xid:${code}:${rack}`, 'xid_pattern', rackEvs)
      } else {
        for (const [node, nodeEvs] of bucket(rackEvs, (e) => e.node_id)) {
          emit(`xid:${code}:${node}`, 'xid_pattern', nodeEvs)
        }
      }
    }
  }

  // 4. Thermal / power anomalies, per rack when 2+ nodes, else per node.
  const thermal = collect((e) => e.kind === 'thermal' || e.kind === 'power')
  for (const [rack, rackEvs] of bucket(thermal, (e) => nodeById.get(e.node_id)!.rack)) {
    const rackNodes = new Set(rackEvs.map((e) => e.node_id))
    if (rackNodes.size >= 2) {
      emit(`thermal:${rack}`, 'rack_thermal_power', rackEvs)
    } else {
      for (const [node, nodeEvs] of bucket(rackEvs, (e) => e.node_id)) {
        emit(`thermal:${node}`, 'rack_thermal_power', nodeEvs)
      }
    }
  }

  // 5. Job failures are symptoms: attach them to an existing hardware/fabric group on the same node.
  for (const e of collect((x) => x.kind === 'job_failed')) {
    const host = groups.find((g) => g.rule !== 'node_fault' && g.events.some((x) => x.node_id === e.node_id))
    if (host) {
      host.events.push(e)
      host.events = sortEvents(host.events)
      claimed.add(e.id)
    }
  }

  // 6. Everything else per node.
  for (const [node, evs] of bucket(collect(() => true), (e) => `${e.kind}:${e.node_id}`)) {
    emit(`node:${node}`, 'node_fault', evs)
  }

  return groups.sort((a, b) => byText(a.key, b.key))
}

function uniq(list: string[]): string[] {
  return [...new Set(list)].sort(byText)
}

function minutesBetween(a: string, b: string): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / 60000)
}

export function computeBlastRadius(nodes: ClusterNode[], affectedNodeIds: string[], severity: IncidentSeverity): BlastRadius {
  const nodeById = new Map(nodes.map((n) => [n.id, n]))
  const affected = uniq(affectedNodeIds)
  const affectedSet = new Set(affected)
  let affectedGpus = 0
  const jobs = new Map<string, BlastRadius['blocked_jobs'][number]>()
  let gpuHours = 0

  for (const id of affected) {
    const n = nodeById.get(id)
    if (!n) continue
    affectedGpus += n.gpu_count
  }

  // A job is blocked / degraded when any of its nodes is in the blast radius.
  for (const n of nodes) {
    if (!n.job_id || !affectedSet.has(n.id)) continue
    if (!jobs.has(n.job_id)) jobs.set(n.job_id, { job_id: n.job_id, job_name: n.job_name, scheduler: n.scheduler, nodes: [] })
  }
  for (const n of [...nodes].sort((a, b) => byText(a.id, b.id))) {
    if (n.job_id && jobs.has(n.job_id)) jobs.get(n.job_id)!.nodes.push(n.id)
  }

  // GPU-hours at risk: for P1 the whole job is exposed for its remaining runtime;
  // for P2 half of it (degraded throughput); for P3 a tenth (watch only).
  const factor = severity === 'P1' ? 1 : severity === 'P2' ? 0.5 : 0.1
  for (const job of jobs.values()) {
    const jobNodes = nodes.filter((n) => n.job_id === job.job_id)
    const gpus = jobNodes.reduce((s, n) => s + n.gpu_count, 0)
    const remaining = Math.max(...jobNodes.map((n) => n.job_remaining_hours ?? 0), 0)
    gpuHours += gpus * remaining * factor
  }
  if (jobs.size === 0 && severity !== 'P3') {
    // Idle but broken capacity still costs: count affected GPUs for a nominal 1 hour repair window.
    gpuHours += affectedGpus * factor
  }

  return {
    affected_nodes: affected,
    affected_gpus: affectedGpus,
    blocked_jobs: [...jobs.values()].sort((a, b) => byText(a.job_id, b.job_id)),
    gpu_hours_at_risk: Math.round(gpuHours * 10) / 10,
  }
}

function classify(group: Group, nodeById: Map<string, ClusterNode>, allGroups: Group[]): {
  severity: IncidentSeverity
  title: string
  root_cause: string
  confidence: number
  signals: ConfidenceSignal[]
  explanation: string[]
} {
  const evs = group.events
  const nodeIds = uniq(evs.map((e) => e.node_id))
  const nodesList = nodeIds.join(', ')
  const signals: ConfidenceSignal[] = []
  const explanation: string[] = []
  const critical = evs.some((e) => e.severity === 'critical')
  const span = minutesBetween(evs[0].occurred_at, evs[evs.length - 1].occurred_at)

  if (evs.length >= 3) signals.push({ label: `${evs.length} correlated events`, weight: 0.15 })
  else if (evs.length === 2) signals.push({ label: '2 correlated events', weight: 0.08 })
  if (nodeIds.length >= 2) signals.push({ label: `${nodeIds.length} nodes affected`, weight: 0.12 })
  if (span <= 30 && evs.length >= 2) signals.push({ label: `all within ${span} min`, weight: 0.1 })

  switch (group.rule) {
    case 'nccl_straggler': {
      const job = group.key.slice('nccl:'.length)
      signals.unshift({ label: `NCCL timeouts share job ${job}`, weight: 0.6 })
      explanation.push(`${evs.length} NCCL hang/timeout event(s) on ${nodesList} all belong to job ${job}.`)
      explanation.push('Grouped by job id: a single straggler rank stalls the whole collective.')
      const jobNodes = [...nodeById.values()].filter((n) => n.job_id === job).map((n) => n.id)
      const fabric = allGroups.find(
        (g) => g.rule === 'ib_leaf_flap' && g.events.some((e) => nodeIds.includes(e.node_id) || jobNodes.includes(e.node_id)),
      )
      if (fabric) {
        signals.push({ label: `fabric errors on ${fabric.key.slice(3)} overlap this job`, weight: 0.12 })
        explanation.push(`InfiniBand errors on ${fabric.key.slice(3)} overlap nodes of this job, a likely transport cause.`)
      }
      return {
        severity: nodeIds.length >= 2 || critical ? 'P1' : 'P2',
        title: `NCCL allreduce hang in ${job}`,
        root_cause: fabric ? `Straggler rank / fabric degradation on ${fabric.key.slice(3)}` : 'Straggler rank stalled in NCCL collective',
        confidence: 0,
        signals,
        explanation,
      }
    }
    case 'ib_leaf_flap': {
      const leaf = group.key.slice(3)
      signals.unshift({ label: `events share leaf switch ${leaf}`, weight: 0.62 })
      const linkDown = evs.filter((e) => e.kind === 'ib_link_down').length
      if (linkDown) signals.push({ label: `${linkDown} link-down event(s)`, weight: 0.08 })
      const ibCount = evs.filter((e) => e.kind === 'ib_flap' || e.kind === 'ib_link_down').length
      const symptoms = evs.length - ibCount
      explanation.push(`${ibCount} InfiniBand flap/link-down event(s) on ${nodesList}, all uplinked to ${leaf}.`)
      if (symptoms) explanation.push(`${symptoms} job failure(s) on the same nodes attached as symptoms of the fabric fault.`)
      explanation.push(`Grouped by leaf switch: a shared ${leaf} fault explains simultaneous port errors better than independent NIC faults.`)
      const downstreamXid = allGroups.find(
        (g) => g.rule === 'xid_pattern' && g.events.some((e) => nodeIds.includes(e.node_id)),
      )
      if (downstreamXid) {
        explanation.push(`GPU faults (${downstreamXid.key}) on the same nodes followed the fabric errors; check the fabric before replacing GPUs.`)
      }
      return {
        severity: nodeIds.length >= 2 || linkDown > 0 ? 'P1' : 'P2',
        title: `InfiniBand leaf switch flap on ${leaf}`,
        root_cause: `${leaf} port or switch instability`,
        confidence: 0,
        signals,
        explanation,
      }
    }
    case 'xid_pattern': {
      const [, code, scope] = group.key.split(':')
      const codeLabel = code === 'ecc' ? 'ECC' : `XID ${code}`
      const meaning: Record<string, string> = {
        '79': 'GPU has fallen off the bus',
        '63': 'ECC page retirement / row remapping',
        '48': 'double-bit ECC error',
        ecc: 'ECC memory error',
      }
      signals.unshift({ label: `same ${codeLabel} signature (${meaning[code] ?? 'GPU hardware fault'})`, weight: 0.58 })
      const gpus = uniq(evs.filter((e) => e.gpu_index != null).map((e) => `${e.node_id}/GPU${e.gpu_index}`))
      explanation.push(`${evs.length} ${codeLabel} event(s) on ${gpus.length ? gpus.join(', ') : nodesList}.`)
      if (scope.startsWith('rack-')) {
        explanation.push(`Merged across ${nodeIds.length} nodes in ${scope}: the same hardware signature on neighbouring nodes points to a shared cause.`)
      } else {
        explanation.push(`Grouped per node: ${evs.length > 1 ? 'repeated ' : ''}${codeLabel} on ${scope}.`)
      }
      const repeats = evs.length >= 2
      let severity: IncidentSeverity
      if (code === '79' || code === '48') severity = nodeIds.length >= 2 || repeats || critical ? 'P1' : 'P2'
      else if (code === '63') severity = 'P2'
      else severity = critical ? 'P2' : 'P3'
      const drainedAfter = nodeIds.every((id) => {
        const n = nodeById.get(id)
        return n && (n.status === 'drained' || n.status === 'maintenance')
      })
      if (drainedAfter) explanation.push('All affected nodes are already drained; tracked for the RMA queue.')
      return {
        severity: drainedAfter ? 'P3' : severity,
        title: `${code === 'ecc' ? 'ECC memory error' : `${codeLabel} ${meaning[code] ?? 'GPU fault'}`} on ${scope.startsWith('rack-') ? `${nodesList} (${scope})` : scope}`,
        root_cause: `${codeLabel}: ${meaning[code] ?? 'GPU hardware fault'}`,
        confidence: 0,
        signals,
        explanation,
      }
    }
    case 'rack_thermal_power': {
      const scope = group.key.slice('thermal:'.length)
      const kinds = uniq(evs.map((e) => e.kind))
      const rackWide = scope.startsWith('rack-')
      signals.unshift({ label: rackWide ? `thermal/power anomalies share ${scope}` : 'thermal/power anomaly on one node', weight: rackWide ? 0.6 : 0.5 })
      explanation.push(`${evs.length} ${kinds.join('/')} event(s) on ${nodesList}.`)
      explanation.push(rackWide ? `Grouped per rack: simultaneous anomalies on ${nodeIds.length} nodes in ${scope} suggest cooling or power delivery.` : 'Grouped per node.')
      return {
        severity: critical ? 'P1' : rackWide ? 'P3' : 'P2',
        title: `${kinds.includes('power') && !kinds.includes('thermal') ? 'Power' : kinds.includes('power') ? 'Thermal/power' : 'Thermal'} anomaly on ${rackWide ? `${scope} (${nodesList})` : scope}`,
        root_cause: rackWide ? `${scope} cooling / power delivery` : `${scope} cooling or fan fault`,
        confidence: 0,
        signals,
        explanation,
      }
    }
    default: {
      signals.unshift({ label: 'events share one node', weight: 0.45 })
      explanation.push(`${evs.length} ${uniq(evs.map((e) => e.kind)).join('/')} event(s) on ${nodesList}.`)
      return {
        severity: critical ? 'P2' : 'P3',
        title: `${evs[0].kind.replace('_', ' ')} on ${nodeIds[0]}`,
        root_cause: evs[0].message,
        confidence: 0,
        signals,
        explanation,
      }
    }
  }
}

export interface BuildIncidentsOptions {
  /** Reference time for age / SLA calculations (ISO). Defaults to the dataset snapshot time supplied by the caller. */
  now: string
  records?: IncidentRecord[]
}

export function buildIncidents(nodes: ClusterNode[], events: TelemetryEvent[], opts: BuildIncidentsOptions): Incident[] {
  const nodeById = new Map(nodes.map((n) => [n.id, n]))
  const groups = groupFaults(nodes, events)
  const records = new Map((opts.records ?? []).map((r) => [r.grouping_key, r]))

  const incidents = groups.map((g): Incident => {
    const c = classify(g, nodeById, groups)
    const confidence = Math.min(0.98, Math.round(c.signals.reduce((s, x) => s + x.weight, 0) * 100) / 100)
    const blast = computeBlastRadius(nodes, g.events.map((e) => e.node_id), c.severity)
    const first = g.events[0].occurred_at
    const last = g.events[g.events.length - 1].occurred_at
    const rec = records.get(g.key)
    const status = rec?.status ?? 'open'
    const sla = SLA[c.severity]
    const ageRef = status === 'acknowledged' && rec?.acknowledged_at ? rec.acknowledged_at : first
    const age = Math.max(0, minutesBetween(first, opts.now))
    const slaAge = Math.max(0, minutesBetween(ageRef, opts.now))
    const limit = status === 'acknowledged' ? sla.resolve_hours * 60 : sla.ack_minutes
    const ratio = limit > 0 ? slaAge / limit : 0
    const sla_state = status === 'resolved' ? 'on_track' : ratio >= 1 ? 'breached' : ratio >= 0.75 ? 'at_risk' : 'on_track'
    const sevWeight = c.severity === 'P1' ? 1000 : c.severity === 'P2' ? 500 : 100
    const urgency = Math.round((sevWeight + Math.min(ratio, 3) * 100 + Math.min(blast.gpu_hours_at_risk / 10, 200)) * 10) / 10
    return {
      key: g.key,
      title: c.title,
      rule: g.rule,
      severity: c.severity,
      status,
      root_cause: c.root_cause,
      confidence,
      confidence_signals: c.signals,
      explanation: c.explanation,
      blast_radius: blast,
      first_seen: first,
      last_seen: last,
      age_minutes: age,
      sla_ack_minutes: sla.ack_minutes,
      sla_resolve_hours: sla.resolve_hours,
      sla_state,
      urgency_score: urgency,
      rank: 0,
      event_ids: g.events.map((e) => e.id),
      acknowledged_by: rec?.acknowledged_by ?? null,
      notes: rec?.notes ?? null,
      record_id: rec?.id ?? null,
    }
  })

  return rankIncidents(incidents)
}

const statusOrder: Record<string, number> = { open: 0, acknowledged: 1, resolved: 2 }

/** Unresolved first, then urgency score (severity, SLA pressure, GPU-hours), then key for stability. */
export function rankIncidents(incidents: Incident[]): Incident[] {
  const sorted = [...incidents].sort(
    (a, b) =>
      statusOrder[a.status] - statusOrder[b.status] ||
      b.urgency_score - a.urgency_score ||
      byText(a.key, b.key),
  )
  return sorted.map((i, idx) => ({ ...i, rank: idx + 1 }))
}
