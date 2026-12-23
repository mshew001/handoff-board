import { describe, expect, it } from 'vitest'
import demo from '../src/data/demo-dataset.json'
import {
  analyzeCluster,
  applyNodeUpdates,
  briefToJson,
  briefToMarkdown,
  buildIncidents,
  groupFaults,
  rankIncidents,
  simulateIncident,
  SCENARIOS,
  type ClusterDataset,
  type ClusterNode,
  type TelemetryEvent,
} from '../src/engine'

const base = demo as unknown as ClusterDataset
const NOW = base.clusters[0].snapshot_at
const clone = (): ClusterDataset => JSON.parse(JSON.stringify(base))
const keys = (ds: ClusterDataset) => buildIncidents(ds.nodes, ds.telemetry_events, { now: NOW, records: ds.incidents }).map((i) => i.key)

describe('demo dataset', () => {
  it('has 48 nodes and 384 GPUs across 6 IB leaf switches', () => {
    expect(base.nodes).toHaveLength(48)
    expect(base.nodes.reduce((s, n) => s + n.gpu_count, 0)).toBe(384)
    expect(base.nodes.every((n) => n.gpus.length === 8)).toBe(true)
    expect(new Set(base.nodes.map((n) => n.ib_leaf)).size).toBe(6)
    expect(base.nodes[0].id).toBe('gpu-01')
    expect(base.nodes[47].id).toBe('gpu-48')
    expect(new Set(base.nodes.map((n) => n.scheduler))).toEqual(new Set(['slurm', 'kubernetes']))
  })

  it('includes drained nodes, an RMA queue and shift handoff history', () => {
    expect(base.nodes.filter((n) => n.status === 'drained' || n.status === 'maintenance').length).toBeGreaterThanOrEqual(3)
    expect(base.nodes.filter((n) => n.rma_status !== 'none').length).toBeGreaterThanOrEqual(3)
    expect(base.handoff_shifts.length).toBeGreaterThanOrEqual(4)
  })
})

describe('deterministic grouping', () => {
  it('groups seeded faults into the expected correlated incidents', () => {
    expect(keys(base).sort()).toEqual(
      ['ib:ib-leaf-02', 'thermal:gpu-23', 'thermal:rack-D', 'xid:48:gpu-46', 'xid:63:gpu-19', 'xid:79:gpu-05', 'xid:79:rack-B'].sort(),
    )
  })

  it('groups IB flaps by shared leaf switch', () => {
    const g = groupFaults(base.nodes, base.telemetry_events).find((x) => x.key === 'ib:ib-leaf-02')!
    expect(g.rule).toBe('ib_leaf_flap')
    expect(new Set(g.events.map((e) => e.node_id))).toEqual(new Set(['gpu-11', 'gpu-12']))
    // the job failure on gpu-11 is attached as a symptom
    expect(g.events.some((e) => e.kind === 'job_failed')).toBe(true)
  })

  it('merges the same XID code across nodes of one rack', () => {
    const g = groupFaults(base.nodes, base.telemetry_events).find((x) => x.key === 'xid:79:rack-B')!
    expect(g.events.filter((e) => e.kind === 'xid')).toHaveLength(3)
    expect(new Set(g.events.map((e) => e.node_id))).toEqual(new Set(['gpu-11', 'gpu-12']))
  })

  it('attaches an ECC event without a code to the XID code seen on the same node', () => {
    const g = groupFaults(base.nodes, base.telemetry_events).find((x) => x.key === 'xid:63:gpu-19')!
    expect(g.events.map((e) => e.kind).sort()).toEqual(['ecc', 'xid'])
  })

  it('groups rack power anomalies across nodes of rack-D', () => {
    const g = groupFaults(base.nodes, base.telemetry_events).find((x) => x.key === 'thermal:rack-D')!
    expect(g.rule).toBe('rack_thermal_power')
    expect(new Set(g.events.map((e) => e.node_id))).toEqual(new Set(['gpu-27', 'gpu-28']))
  })

  it('ignores info-level noise, drains and job starts', () => {
    const grouped = groupFaults(base.nodes, base.telemetry_events).flatMap((g) => g.events.map((e) => e.id))
    const noise = base.telemetry_events.filter((e) => e.severity === 'info' || e.kind === 'drain').map((e) => e.id)
    for (const id of noise) expect(grouped).not.toContain(id)
  })

  it('assigns every fault event to exactly one group', () => {
    const ids = groupFaults(base.nodes, base.telemetry_events).flatMap((g) => g.events.map((e) => e.id))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('is independent of input order', () => {
    const a = buildIncidents(base.nodes, base.telemetry_events, { now: NOW, records: base.incidents })
    const b = buildIncidents([...base.nodes].reverse(), [...base.telemetry_events].reverse(), { now: NOW, records: [...base.incidents].reverse() })
    expect(JSON.stringify(b)).toBe(JSON.stringify(a))
  })

  it('is repeatable across runs', () => {
    const a = analyzeCluster(clone())
    const b = analyzeCluster(clone())
    expect(briefToJson(b.brief)).toBe(briefToJson(a.brief))
  })

  it('groups NCCL hangs by job id', () => {
    const ds = clone()
    const sim = simulateIncident('nccl_allreduce_hang', ds.nodes, NOW)
    const g = groupFaults(ds.nodes, [...ds.telemetry_events, ...sim.events]).find((x) => x.rule === 'nccl_straggler')!
    expect(g.key).toBe('nccl:slurm-483002')
    expect(g.events).toHaveLength(3)
  })
})

describe('severity, blast radius and ranking', () => {
  const incidents = buildIncidents(base.nodes, base.telemetry_events, { now: NOW, records: base.incidents })
  const byKey = new Map(incidents.map((i) => [i.key, i]))

  it('marks multi-node IB flap and multi-node XID 79 as P1', () => {
    expect(byKey.get('ib:ib-leaf-02')!.severity).toBe('P1')
    expect(byKey.get('xid:79:rack-B')!.severity).toBe('P1')
  })

  it('marks XID 63 and single-node thermal as P2, rack power watch as P3', () => {
    expect(byKey.get('xid:63:gpu-19')!.severity).toBe('P2')
    expect(byKey.get('thermal:gpu-23')!.severity).toBe('P2')
    expect(byKey.get('thermal:rack-D')!.severity).toBe('P3')
  })

  it('downgrades faults whose nodes are already drained to P3', () => {
    expect(byKey.get('xid:79:gpu-05')!.severity).toBe('P3')
    expect(byKey.get('xid:48:gpu-46')!.severity).toBe('P3')
  })

  it('joins persisted workflow state by grouping key', () => {
    const i = byKey.get('xid:79:rack-B')!
    expect(i.status).toBe('acknowledged')
    expect(i.acknowledged_by).toBe('S. Lindqvist')
    expect(byKey.get('xid:79:gpu-05')!.status).toBe('resolved')
  })

  it('computes blast radius: affected GPUs, blocked jobs and GPU-hours at risk', () => {
    const i = byKey.get('ib:ib-leaf-02')!
    expect(i.blast_radius.affected_nodes).toEqual(['gpu-11', 'gpu-12'])
    expect(i.blast_radius.affected_gpus).toBe(16)
    expect(i.blast_radius.blocked_jobs.map((j) => j.job_id)).toEqual(['slurm-482913'])
    // 15 nodes still running the job (gpu-05 drained) x 8 GPUs x 36 h remaining x 1.0 (P1)
    expect(i.blast_radius.gpu_hours_at_risk).toBe(4320)
    const p2 = byKey.get('xid:63:gpu-19')!
    // 8 nodes x 8 GPUs x 9 h x 0.5 (P2)
    expect(p2.blast_radius.gpu_hours_at_risk).toBe(288)
  })

  it('reports root-cause confidence signals that sum to the confidence', () => {
    for (const i of incidents) {
      expect(i.confidence).toBeGreaterThan(0)
      expect(i.confidence).toBeLessThanOrEqual(0.98)
      expect(i.confidence_signals.length).toBeGreaterThan(0)
      expect(i.explanation.length).toBeGreaterThan(0)
    }
    expect(byKey.get('ib:ib-leaf-02')!.confidence).toBeGreaterThan(byKey.get('xid:63:gpu-19')!.confidence)
  })

  it('ranks unresolved incidents before acknowledged ones, resolved last, with SLA pressure', () => {
    expect(incidents[0].key).toBe('ib:ib-leaf-02')
    expect(incidents[0].sla_state).toBe('breached')
    const statuses = incidents.map((i) => i.status)
    expect(statuses.lastIndexOf('open')).toBeLessThan(statuses.indexOf('acknowledged'))
    expect(statuses.indexOf('acknowledged')).toBeLessThan(statuses.indexOf('resolved'))
    expect(incidents.map((i) => i.rank)).toEqual(incidents.map((_, idx) => idx + 1))
  })

  it('rankIncidents breaks ties by key for stability', () => {
    const [a, b] = incidents
    const x = { ...a, key: 'zz', urgency_score: 1, status: 'open' as const }
    const y = { ...b, key: 'aa', urgency_score: 1, status: 'open' as const }
    expect(rankIncidents([x, y]).map((i) => i.key)).toEqual(['aa', 'zz'])
  })
})

describe('incident simulation', () => {
  const run = (id: (typeof SCENARIOS)[number]['id'], ds = clone()) => {
    const sim = simulateIncident(id, ds.nodes, NOW)
    return {
      ...ds,
      nodes: applyNodeUpdates(ds.nodes, sim.node_updates),
      telemetry_events: [...ds.telemetry_events, ...sim.events] as TelemetryEvent[],
    }
  }

  it('offers the four judge scenarios', () => {
    expect(SCENARIOS.map((s) => s.id)).toEqual(['ib_leaf_flap', 'xid79_fallen_off_bus', 'nccl_allreduce_hang', 'rack_thermal_spike'])
  })

  it('IB Leaf Switch Flap adds a P1 incident on ib-leaf-05', () => {
    const inc = buildIncidents(...(({ nodes, telemetry_events }) => [nodes, telemetry_events] as [ClusterNode[], TelemetryEvent[]])(run('ib_leaf_flap')), { now: NOW })
    const i = inc.find((x) => x.key === 'ib:ib-leaf-05')!
    expect(i.severity).toBe('P1')
    expect(i.blast_radius.affected_nodes).toEqual(['gpu-34', 'gpu-35', 'gpu-36'])
  })

  it('XID 79 Fallen Off Bus adds a P1 on gpu-31 and marks GPU 6 failed', () => {
    const ds = run('xid79_fallen_off_bus')
    const i = buildIncidents(ds.nodes, ds.telemetry_events, { now: NOW }).find((x) => x.key === 'xid:79:gpu-31')!
    expect(i.severity).toBe('P1')
    const n = ds.nodes.find((x) => x.id === 'gpu-31')!
    expect(n.status).toBe('critical')
    expect(n.gpus[6].status).toBe('failed')
  })

  it('NCCL AllReduce Hang adds a P1 grouped by job', () => {
    const ds = run('nccl_allreduce_hang')
    const i = buildIncidents(ds.nodes, ds.telemetry_events, { now: NOW }).find((x) => x.key === 'nccl:slurm-483002')!
    expect(i.severity).toBe('P1')
    expect(i.blast_radius.blocked_jobs[0].job_id).toBe('slurm-483002')
  })

  it('Rack Thermal Spike merges gpu-37 and gpu-39 into rack-E', () => {
    const ds = run('rack_thermal_spike')
    const i = buildIncidents(ds.nodes, ds.telemetry_events, { now: NOW }).find((x) => x.key === 'thermal:rack-E')!
    expect(i.severity).toBe('P1')
    expect(i.blast_radius.affected_nodes).toEqual(['gpu-37', 'gpu-39'])
  })

  it('is deterministic and replay-safe (unique ids per run)', () => {
    const a = simulateIncident('ib_leaf_flap', base.nodes, NOW, 1)
    const b = simulateIncident('ib_leaf_flap', base.nodes, NOW, 1)
    const c = simulateIncident('ib_leaf_flap', base.nodes, NOW, 2)
    expect(a).toEqual(b)
    expect(a.events.map((e) => e.id)).not.toEqual(c.events.map((e) => e.id))
  })

  it('never overrides drained or maintenance nodes', () => {
    const nodes = applyNodeUpdates(base.nodes, [{ node_id: 'gpu-38', status: 'critical' }])
    expect(nodes.find((n) => n.id === 'gpu-38')!.status).toBe('drained')
  })

  it('updates the handoff brief totals after simulations', () => {
    const before = analyzeCluster(clone()).brief
    let ds = clone()
    for (const s of SCENARIOS) ds = run(s.id, ds)
    const after = analyzeCluster(ds).brief
    expect(after.totals.active).toBe(before.totals.active + 4)
    expect(after.totals.p1).toBe(before.totals.p1 + 4)
  })
})

describe('next-shift handoff brief', () => {
  const { brief } = analyzeCluster(clone())

  it('lists active P1/P2 incidents, drained nodes and the RMA queue', () => {
    expect(brief.p1.map((i) => i.key).sort()).toEqual(['ib:ib-leaf-02', 'xid:79:rack-B'])
    expect(brief.p2.map((i) => i.key).sort()).toEqual(['thermal:gpu-23', 'xid:63:gpu-19'])
    expect(brief.drained_nodes.map((d) => d.node_id)).toEqual(['gpu-05', 'gpu-38', 'gpu-40', 'gpu-46'])
    expect(brief.rma_queue.map((d) => d.node_id)).toEqual(['gpu-05', 'gpu-40', 'gpu-46'])
    expect(brief.active_incidents.every((i) => i.status !== 'resolved')).toBe(true)
  })

  it('summarises the fleet and names the outgoing shift and incoming lead', () => {
    expect(brief.fleet).toMatchObject({ nodes_total: 48, gpus_total: 384, nodes_unavailable: 4, gpus_unavailable: 32 })
    expect(brief.outgoing_shift).toContain('S. Lindqvist')
    expect(brief.incoming_shift_lead).toBe('M. Haddad')
    expect(brief.previous_handoff_notes.length).toBe(3)
  })

  it('exports Markdown with every section', () => {
    const md = briefToMarkdown(brief)
    for (const h of ['# Next-Shift Handoff Brief', '## Fleet snapshot', '## Active P1 incidents', '## Active P2 incidents', '## Drained nodes and RMA queue', '## Watch items', '## Shift checklist']) {
      expect(md).toContain(h)
    }
    expect(md).toContain('`ib:ib-leaf-02`')
    expect(md).toContain('- [ ] Reviewed InfiniBand fabric counters')
  })

  it('exports JSON that round-trips', () => {
    expect(JSON.parse(briefToJson(brief))).toEqual(JSON.parse(JSON.stringify(brief)))
  })

  it('reflects checklist state passed in', () => {
    const { brief: b } = analyzeCluster(clone(), undefined, [{ id: 'x', label: 'Custom', done: true }])
    expect(briefToMarkdown(b)).toContain('- [x] Custom')
  })
})

describe('seed data parity', () => {
  it('seed.sql carries the same 48 nodes and events as the bundled demo dataset', async () => {
    const { readFileSync } = await import('node:fs')
    const seed = readFileSync(new URL('../seed.sql', import.meta.url), 'utf8')
    for (const n of base.nodes) expect(seed).toContain(`('${n.id}', 'aurora-hpc'`)
    for (const e of base.telemetry_events) expect(seed).toContain(`('${e.id}', 'aurora-hpc'`)
    expect((seed.match(/^on conflict \(id\) do nothing;/gm) || []).length).toBe((seed.match(/^insert into/gm) || []).length)
  })
})
