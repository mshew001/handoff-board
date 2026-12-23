// Deterministic "Simulate Incident" scenarios for the judge demo.
// Each scenario returns telemetry events (and node state changes) that the
// grouping engine then folds into the incident queue and the handoff brief.

import type { ClusterNode, GpuState, NodeStatus, TelemetryEvent } from './types'

export type ScenarioId = 'ib_leaf_flap' | 'xid79_fallen_off_bus' | 'nccl_allreduce_hang' | 'rack_thermal_spike'

export interface Scenario {
  id: ScenarioId
  label: string
  description: string
}

export const SCENARIOS: Scenario[] = [
  { id: 'ib_leaf_flap', label: 'IB Leaf Switch Flap', description: 'ib-leaf-05 ports flap on gpu-34..gpu-36 during llm-serve traffic.' },
  { id: 'xid79_fallen_off_bus', label: 'XID 79 Fallen Off Bus', description: 'gpu-31 loses GPU 6 from the PCIe bus twice within minutes.' },
  { id: 'nccl_allreduce_hang', label: 'NCCL AllReduce Hang', description: 'rlhf-reward-sweep stalls in allreduce across gpu-42..gpu-44.' },
  { id: 'rack_thermal_spike', label: 'Rack Thermal Spike', description: 'Rack E inlet temperature climbs on gpu-37 and gpu-39.' },
]

export interface SimulationResult {
  events: TelemetryEvent[]
  node_updates: { node_id: string; status: NodeStatus; gpus?: GpuState[] }[]
}

const CLUSTER = 'aurora-hpc'

function mk(
  scenario: ScenarioId,
  run: number,
  seq: number,
  at: string,
  node: string,
  kind: TelemetryEvent['kind'],
  severity: TelemetryEvent['severity'],
  message: string,
  extra: Partial<TelemetryEvent> = {},
): TelemetryEvent {
  return {
    id: `sim-${scenario}-${run}-${seq}`,
    cluster_id: CLUSTER,
    node_id: node,
    gpu_index: null,
    kind,
    xid_code: null,
    severity,
    message: `[simulated] ${message}`,
    job_id: null,
    ib_leaf: null,
    occurred_at: at,
    ...extra,
  }
}

function plusMinutes(iso: string, m: number): string {
  return new Date(Date.parse(iso) + m * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function markGpus(nodes: ClusterNode[], nodeId: string, idx: number[], status: GpuState['status'], xid: number | null): GpuState[] | undefined {
  const n = nodes.find((x) => x.id === nodeId)
  if (!n) return undefined
  return n.gpus.map((g) => (idx.includes(g.index) ? { ...g, status, xid } : g))
}

/**
 * Build the events for a scenario. `run` makes ids unique when a scenario is replayed;
 * `at` is the simulated start time (the dataset snapshot time in the demo).
 */
export function simulateIncident(scenario: ScenarioId, nodes: ClusterNode[], at: string, run = 1): SimulationResult {
  const t = (m: number) => plusMinutes(at, m + (run - 1) * 20)
  switch (scenario) {
    case 'ib_leaf_flap':
      return {
        events: [
          mk(scenario, run, 1, t(1), 'gpu-34', 'ib_flap', 'warning', 'ib0 port flapped 6 times in 3 min (leaf ib-leaf-05 port 34)', { ib_leaf: 'ib-leaf-05', job_id: 'k8s-infer-serve-2b91' }),
          mk(scenario, run, 2, t(2), 'gpu-35', 'ib_link_down', 'critical', 'ib0 link down for 18 s (leaf ib-leaf-05 port 35)', { ib_leaf: 'ib-leaf-05', job_id: 'k8s-infer-serve-2b91' }),
          mk(scenario, run, 3, t(4), 'gpu-36', 'ib_flap', 'warning', 'ib0 port flapped 5 times (leaf ib-leaf-05 port 36)', { ib_leaf: 'ib-leaf-05', job_id: 'k8s-infer-serve-2b91' }),
          mk(scenario, run, 4, t(5), 'gpu-34', 'ib_flap', 'warning', 'ib0 symbol error counter spiking on leaf ib-leaf-05', { ib_leaf: 'ib-leaf-05', job_id: 'k8s-infer-serve-2b91' }),
        ],
        node_updates: ['gpu-34', 'gpu-35', 'gpu-36'].map((node_id) => ({ node_id, status: 'warning' as NodeStatus })),
      }
    case 'xid79_fallen_off_bus':
      return {
        events: [
          mk(scenario, run, 1, t(1), 'gpu-31', 'xid', 'critical', 'XID 79: GPU has fallen off the bus (GPU 6)', { gpu_index: 6, xid_code: 79 }),
          mk(scenario, run, 2, t(3), 'gpu-31', 'xid', 'critical', 'XID 79: GPU has fallen off the bus (GPU 6) again after driver reset', { gpu_index: 6, xid_code: 79 }),
        ],
        node_updates: [{ node_id: 'gpu-31', status: 'critical', gpus: markGpus(nodes, 'gpu-31', [6], 'failed', 79) }],
      }
    case 'nccl_allreduce_hang':
      return {
        events: [
          mk(scenario, run, 1, t(1), 'gpu-42', 'nccl_hang', 'critical', 'NCCL WARN watchdog timeout: allreduce hung for 600 s', { job_id: 'slurm-483002' }),
          mk(scenario, run, 2, t(2), 'gpu-43', 'nccl_hang', 'critical', 'NCCL allreduce timeout waiting for rank on gpu-42', { job_id: 'slurm-483002' }),
          mk(scenario, run, 3, t(2), 'gpu-44', 'nccl_hang', 'warning', 'NCCL allreduce straggler: rank stalled', { job_id: 'slurm-483002' }),
        ],
        node_updates: ['gpu-42', 'gpu-43', 'gpu-44'].map((node_id) => ({ node_id, status: 'warning' as NodeStatus })),
      }
    case 'rack_thermal_spike':
      return {
        events: [
          mk(scenario, run, 1, t(1), 'gpu-37', 'thermal', 'critical', 'GPU 2 temperature 95C, thermal slowdown active', { gpu_index: 2 }),
          mk(scenario, run, 2, t(2), 'gpu-39', 'thermal', 'warning', 'GPU 0 temperature 89C, rack E inlet 38C', { gpu_index: 0 }),
          mk(scenario, run, 3, t(3), 'gpu-37', 'thermal', 'critical', 'GPU 5 temperature 96C, clocks throttled 30%', { gpu_index: 5 }),
        ],
        node_updates: [
          { node_id: 'gpu-37', status: 'critical', gpus: markGpus(nodes, 'gpu-37', [2, 5], 'critical', null) },
          { node_id: 'gpu-39', status: 'warning', gpus: markGpus(nodes, 'gpu-39', [0], 'warning', null) },
        ],
      }
  }
}

export function applyNodeUpdates(nodes: ClusterNode[], updates: SimulationResult['node_updates']): ClusterNode[] {
  return nodes.map((n) => {
    const u = updates.find((x) => x.node_id === n.id)
    if (!u) return n
    // Never override a drained / maintenance node.
    if (n.status === 'drained' || n.status === 'maintenance') return n
    return { ...n, status: u.status, gpus: u.gpus ?? n.gpus }
  })
}
