export * from './types'
export * from './grouping'
export * from './handoff'
export * from './simulation'

import type { ClusterDataset, HandoffBrief, Incident } from './types'
import { buildIncidents } from './grouping'
import { buildHandoffBrief } from './handoff'
import type { ChecklistItem } from './types'

/** One call: dataset -> ranked incidents + next-shift brief. Deterministic for a given `now`. */
export function analyzeCluster(ds: ClusterDataset, now?: string, checklist?: ChecklistItem[]): { incidents: Incident[]; brief: HandoffBrief } {
  const cluster = ds.clusters[0]
  const ref = now ?? cluster.snapshot_at
  const incidents = buildIncidents(ds.nodes, ds.telemetry_events, { now: ref, records: ds.incidents })
  const brief = buildHandoffBrief({ cluster, nodes: ds.nodes, incidents, shifts: ds.handoff_shifts, now: ref, checklist })
  return { incidents, brief }
}
