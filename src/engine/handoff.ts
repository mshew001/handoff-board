// Compiles the structured Next-Shift Handoff Brief from ranked incidents + node state.

import type {
  ChecklistItem,
  Cluster,
  ClusterNode,
  DrainedNode,
  HandoffBrief,
  HandoffShift,
  Incident,
} from './types'

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export interface BriefInput {
  cluster: Cluster
  nodes: ClusterNode[]
  incidents: Incident[]
  shifts: HandoffShift[]
  now: string
  checklist?: ChecklistItem[]
}

export const DEFAULT_CHECKLIST: ChecklistItem[] = [
  { id: 'p1', label: 'Walk through every active P1 with the outgoing lead', done: false },
  { id: 'fabric', label: 'Reviewed InfiniBand fabric counters', done: false },
  { id: 'drained', label: 'Confirmed drained nodes and RMA queue', done: false },
  { id: 'jobs', label: 'Checked long-running training jobs', done: false },
  { id: 'logs', label: 'Attached diagnostic logs for open hardware faults', done: false },
]

export function buildHandoffBrief(input: BriefInput): HandoffBrief {
  const { cluster, incidents, now } = input
  const nodes = [...input.nodes].sort((a, b) => byText(a.id, b.id))
  const active = incidents.filter((i) => i.status !== 'resolved')
  const p1 = active.filter((i) => i.severity === 'P1')
  const p2 = active.filter((i) => i.severity === 'P2')

  const unavailable = nodes.filter((n) => n.status === 'drained' || n.status === 'maintenance')
  const drained: DrainedNode[] = unavailable.map((n) => ({
    node_id: n.id,
    status: n.status,
    reason: n.drain_reason,
    rma_status: n.rma_status,
    rack: n.rack,
    ib_leaf: n.ib_leaf,
    gpus: n.gpu_count,
  }))
  const rma = drained.filter((d) => d.rma_status !== 'none')

  const watch: HandoffBrief['watch_items'] = []
  for (const i of active.filter((x) => x.severity === 'P3')) {
    watch.push({ key: i.key, title: i.title, detail: `${i.blast_radius.affected_nodes.join(', ')} - ${i.root_cause}` })
  }
  for (const n of nodes.filter((x) => x.status === 'warning')) {
    const covered = active.some((i) => i.blast_radius.affected_nodes.includes(n.id))
    if (!covered) watch.push({ key: `node:${n.id}`, title: `${n.id} in warning state`, detail: `${n.rack} / ${n.ib_leaf}` })
  }
  for (const i of incidents.filter((x) => x.status === 'resolved')) {
    watch.push({ key: `resolved:${i.key}`, title: `Resolved this cycle: ${i.title}`, detail: 'Confirm it stays quiet during the incoming shift.' })
  }

  const shifts = [...input.shifts].sort((a, b) => byText(b.starts_at, a.starts_at) || byText(a.id, b.id))
  const current = shifts[0]
  const previous = shifts
    .slice(1)
    .filter((s) => s.notes && s.notes.trim())
    .slice(0, 3)
    .map((s) => ({ shift_label: s.shift_label, outgoing_lead: s.outgoing_lead, notes: s.notes!.trim() }))

  const blocked = new Set<string>()
  for (const i of active) for (const j of i.blast_radius.blocked_jobs) blocked.add(j.job_id)

  return {
    cluster_id: cluster.id,
    cluster_name: cluster.name,
    generated_at: now,
    outgoing_shift: current ? `${current.shift_label}${current.outgoing_lead ? ` - ${current.outgoing_lead}` : ''}` : null,
    incoming_shift_lead: current?.incoming_lead ?? null,
    fleet: {
      nodes_total: nodes.length,
      gpus_total: nodes.reduce((s, n) => s + n.gpu_count, 0),
      nodes_healthy: nodes.filter((n) => n.status === 'healthy').length,
      nodes_warning: nodes.filter((n) => n.status === 'warning').length,
      nodes_critical: nodes.filter((n) => n.status === 'critical').length,
      nodes_unavailable: unavailable.length,
      gpus_unavailable: unavailable.reduce((s, n) => s + n.gpu_count, 0),
    },
    active_incidents: active,
    p1,
    p2,
    drained_nodes: drained,
    rma_queue: rma,
    watch_items: watch,
    previous_handoff_notes: previous,
    checklist: input.checklist ?? DEFAULT_CHECKLIST.map((c) => ({ ...c })),
    totals: {
      active: active.length,
      p1: p1.length,
      p2: p2.length,
      gpu_hours_at_risk: Math.round(active.reduce((s, i) => s + i.blast_radius.gpu_hours_at_risk, 0) * 10) / 10,
      blocked_jobs: blocked.size,
    },
  }
}

function incidentLine(i: Incident): string {
  const jobs = i.blast_radius.blocked_jobs.map((j) => j.job_id).join(', ') || 'none'
  return (
    `- **[${i.severity}] ${i.title}** (${i.status}, SLA ${i.sla_state.replace('_', ' ')})\n` +
    `  - Grouping: \`${i.key}\` via ${i.rule.replace(/_/g, ' ')}, root-cause confidence ${Math.round(i.confidence * 100)}%\n` +
    `  - Blast radius: ${i.blast_radius.affected_nodes.length} node(s) / ${i.blast_radius.affected_gpus} GPU(s); blocked jobs: ${jobs}; ~${i.blast_radius.gpu_hours_at_risk} GPU-hours at risk\n` +
    `  - Why grouped: ${i.explanation.join(' ')}` +
    (i.acknowledged_by ? `\n  - Acknowledged by ${i.acknowledged_by}` : '') +
    (i.notes ? `\n  - Notes: ${i.notes}` : '')
  )
}

export function briefToMarkdown(b: HandoffBrief): string {
  const lines: string[] = []
  lines.push(`# Next-Shift Handoff Brief: ${b.cluster_name}`)
  lines.push('')
  lines.push(`Generated: ${b.generated_at}`)
  if (b.outgoing_shift) lines.push(`Outgoing shift: ${b.outgoing_shift}`)
  if (b.incoming_shift_lead) lines.push(`Incoming lead: ${b.incoming_shift_lead}`)
  lines.push('')
  lines.push('## Fleet snapshot')
  lines.push('')
  lines.push(
    `${b.fleet.nodes_total} nodes / ${b.fleet.gpus_total} GPUs: ${b.fleet.nodes_healthy} healthy, ${b.fleet.nodes_warning} warning, ` +
      `${b.fleet.nodes_critical} critical, ${b.fleet.nodes_unavailable} drained/maintenance (${b.fleet.gpus_unavailable} GPUs unavailable).`,
  )
  lines.push(
    `Active incidents: ${b.totals.active} (${b.totals.p1} P1, ${b.totals.p2} P2). Blocked/degraded jobs: ${b.totals.blocked_jobs}. ~${b.totals.gpu_hours_at_risk} GPU-hours at risk (summed per incident; incidents sharing a job overlap).`,
  )
  lines.push('')
  lines.push('## Active P1 incidents')
  lines.push('')
  lines.push(b.p1.length ? b.p1.map(incidentLine).join('\n') : '- None')
  lines.push('')
  lines.push('## Active P2 incidents')
  lines.push('')
  lines.push(b.p2.length ? b.p2.map(incidentLine).join('\n') : '- None')
  lines.push('')
  lines.push('## Drained nodes and RMA queue')
  lines.push('')
  lines.push(
    b.drained_nodes.length
      ? b.drained_nodes
          .map((d) => `- ${d.node_id} (${d.status}, ${d.rack}, ${d.ib_leaf}): ${d.reason ?? 'no reason recorded'}; RMA: ${d.rma_status.replace('_', ' ')}`)
          .join('\n')
      : '- None',
  )
  lines.push('')
  lines.push('## Watch items')
  lines.push('')
  lines.push(b.watch_items.length ? b.watch_items.map((w) => `- ${w.title}: ${w.detail}`).join('\n') : '- None')
  lines.push('')
  lines.push('## Notes from previous shifts')
  lines.push('')
  lines.push(
    b.previous_handoff_notes.length
      ? b.previous_handoff_notes.map((p) => `- ${p.shift_label}${p.outgoing_lead ? ` (${p.outgoing_lead})` : ''}: ${p.notes}`).join('\n')
      : '- None',
  )
  lines.push('')
  lines.push('## Shift checklist')
  lines.push('')
  lines.push(b.checklist.map((c) => `- [${c.done ? 'x' : ' '}] ${c.label}`).join('\n'))
  lines.push('')
  return lines.join('\n')
}

export function briefToJson(b: HandoffBrief): string {
  return JSON.stringify(b, null, 2) + '\n'
}
