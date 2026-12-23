// Pure data types for the Handoff Board engine. No DOM, no network, no clock.

export type NodeStatus = 'healthy' | 'warning' | 'critical' | 'drained' | 'maintenance'
export type GpuStatus = 'healthy' | 'warning' | 'critical' | 'failed' | 'offline'
export type RmaStatus = 'none' | 'queued' | 'scheduled' | 'in_progress' | 'replaced'
export type Scheduler = 'slurm' | 'kubernetes'

export interface GpuState {
  index: number
  status: GpuStatus
  temp_c: number
  utilization_pct: number
  xid: number | null
}

export interface Cluster {
  id: string
  name: string
  description: string | null
  node_count: number
  gpu_count: number
  schedulers: string[]
  snapshot_at: string
}

export interface ClusterNode {
  id: string
  cluster_id: string
  hostname: string
  rack: string
  ib_leaf: string
  status: NodeStatus
  scheduler: Scheduler
  gpu_model: string
  gpu_count: number
  gpus: GpuState[]
  drain_reason: string | null
  rma_status: RmaStatus
  job_id: string | null
  job_name: string | null
  job_user: string | null
  job_remaining_hours: number | null
}

export type EventKind =
  | 'xid' | 'ecc' | 'thermal' | 'power' | 'ib_flap' | 'ib_link_down'
  | 'nccl_hang' | 'drain' | 'job_start' | 'job_failed' | 'recovered'

export type EventSeverity = 'info' | 'warning' | 'critical'

export interface TelemetryEvent {
  id: string
  cluster_id: string
  node_id: string
  gpu_index: number | null
  kind: EventKind
  xid_code: number | null
  severity: EventSeverity
  message: string
  job_id: string | null
  ib_leaf: string | null
  occurred_at: string
}

export type IncidentSeverity = 'P1' | 'P2' | 'P3'
export type IncidentStatus = 'open' | 'acknowledged' | 'resolved'

/** Persisted workflow state for an incident (the `incidents` table). */
export interface IncidentRecord {
  id: string
  cluster_id: string
  grouping_key: string
  title: string
  severity: IncidentSeverity
  status: IncidentStatus
  rule: string | null
  root_cause: string | null
  confidence: number | null
  affected_nodes: string[]
  affected_gpus: number
  blocked_jobs: string[]
  gpu_hours_at_risk: number
  explanation: string | null
  acknowledged_by: string | null
  acknowledged_at: string | null
  resolved_at: string | null
  notes: string | null
}

export interface ChecklistItem {
  id: string
  label: string
  done: boolean
}

export interface HandoffShift {
  id: string
  cluster_id: string
  shift_label: string
  outgoing_lead: string | null
  incoming_lead: string | null
  starts_at: string
  ends_at: string | null
  summary: string | null
  notes: string | null
  checklist: ChecklistItem[]
  brief_markdown: string | null
}

export interface DiagnosticUpload {
  id: string
  cluster_id: string
  node_id: string | null
  incident_id: string | null
  filename: string
  content_type: string
  size_bytes: number
  content: string
  uploaded_by_name: string | null
  created_at?: string
}

export interface ClusterDataset {
  clusters: Cluster[]
  nodes: ClusterNode[]
  telemetry_events: TelemetryEvent[]
  incidents: IncidentRecord[]
  handoff_shifts: HandoffShift[]
  diagnostic_uploads: DiagnosticUpload[]
}

export type GroupingRule =
  | 'nccl_straggler'
  | 'ib_leaf_flap'
  | 'xid_pattern'
  | 'rack_thermal_power'
  | 'node_fault'

export interface ConfidenceSignal {
  label: string
  weight: number
}

export interface BlastRadius {
  affected_nodes: string[]
  affected_gpus: number
  blocked_jobs: { job_id: string; job_name: string | null; scheduler: Scheduler | null; nodes: string[] }[]
  gpu_hours_at_risk: number
}

export interface Incident {
  /** Deterministic grouping key, stable across runs and used to join persisted workflow state. */
  key: string
  title: string
  rule: GroupingRule
  severity: IncidentSeverity
  status: IncidentStatus
  root_cause: string
  confidence: number
  confidence_signals: ConfidenceSignal[]
  explanation: string[]
  blast_radius: BlastRadius
  first_seen: string
  last_seen: string
  age_minutes: number
  sla_ack_minutes: number
  sla_resolve_hours: number
  sla_state: 'on_track' | 'at_risk' | 'breached'
  urgency_score: number
  rank: number
  event_ids: string[]
  acknowledged_by: string | null
  notes: string | null
  record_id: string | null
}

export interface DrainedNode {
  node_id: string
  status: NodeStatus
  reason: string | null
  rma_status: RmaStatus
  rack: string
  ib_leaf: string
  gpus: number
}

export interface HandoffBrief {
  cluster_id: string
  cluster_name: string
  generated_at: string
  outgoing_shift: string | null
  incoming_shift_lead: string | null
  fleet: {
    nodes_total: number
    gpus_total: number
    nodes_healthy: number
    nodes_warning: number
    nodes_critical: number
    nodes_unavailable: number
    gpus_unavailable: number
  }
  active_incidents: Incident[]
  p1: Incident[]
  p2: Incident[]
  drained_nodes: DrainedNode[]
  rma_queue: DrainedNode[]
  watch_items: { key: string; title: string; detail: string }[]
  previous_handoff_notes: { shift_label: string; outgoing_lead: string | null; notes: string }[]
  checklist: ChecklistItem[]
  totals: { active: number; p1: number; p2: number; gpu_hours_at_risk: number; blocked_jobs: number }
}
