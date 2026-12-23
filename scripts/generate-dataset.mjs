// Generates the deterministic demo dataset shared by the offline demo mode
// (src/data/demo-dataset.json) and the Postgres seed (seed.sql).
// Run: npm run generate:data
import { writeFileSync } from 'node:fs'

const CLUSTER_ID = 'aurora-hpc'
const SNAPSHOT_AT = '2026-12-22T23:00:00Z' // 18:00 ET, start of the incoming evening shift

const pad = (n) => String(n).padStart(2, '0')
const leafOf = (i) => 'ib-leaf-' + pad(Math.floor((i - 1) / 8) + 1)
const rackOf = (i) => 'rack-' + String.fromCharCode(65 + Math.floor((i - 1) / 8))
const nodeId = (i) => 'gpu-' + pad(i)
function range(a, b) { const r = []; for (let i = a; i <= b; i++) r.push(i); return r }

const jobs = [
  { job_id: 'slurm-482913', job_name: 'llm-70b-pretrain', scheduler: 'slurm', user: 'nlp-team', nodes: range(1, 16), remaining: 36 },
  { job_id: 'k8s-train-aurora-7f3c', job_name: 'aurora-moe-finetune', scheduler: 'kubernetes', user: 'research-moe', nodes: range(17, 24), remaining: 9 },
  { job_id: 'slurm-482977', job_name: 'vision-vit-h-train', scheduler: 'slurm', user: 'cv-lab', nodes: range(25, 30), remaining: 5 },
  { job_id: 'k8s-infer-serve-2b91', job_name: 'llm-serve-replicas', scheduler: 'kubernetes', user: 'serving', nodes: range(33, 36), remaining: 72 },
  { job_id: 'slurm-483002', job_name: 'rlhf-reward-sweep', scheduler: 'slurm', user: 'align-team', nodes: range(41, 44), remaining: 14 },
]
const jobOf = (i) => jobs.find((j) => j.nodes.includes(i))

const overrides = {
  5: { status: 'drained', drain_reason: 'XID 79: GPU 3 fallen off the bus (repeated twice in 24h)', rma_status: 'queued' },
  11: { status: 'critical' },
  12: { status: 'critical' },
  19: { status: 'warning' },
  23: { status: 'warning' },
  27: { status: 'warning' },
  28: { status: 'warning' },
  38: { status: 'drained', drain_reason: 'Scheduled firmware + driver upgrade (550.x -> 560.x)', rma_status: 'none' },
  40: { status: 'maintenance', drain_reason: 'RMA: PSU replacement in progress by datacenter techs', rma_status: 'in_progress' },
  46: { status: 'drained', drain_reason: 'XID 48: double-bit ECC error on GPU 6', rma_status: 'scheduled' },
}

const nodes = []
for (let i = 1; i <= 48; i++) {
  const o = overrides[i] ?? {}
  const status = o.status ?? 'healthy'
  const job = status === 'healthy' || status === 'warning' || status === 'critical' ? jobOf(i) : undefined
  const gpus = []
  for (let g = 0; g < 8; g++) {
    let gs = 'healthy'
    let temp = 52 + ((i * 7 + g * 3) % 14)
    let util = job ? 84 + ((i * 5 + g * 11) % 15) : 0
    let xid = null
    if (status === 'drained' || status === 'maintenance') { gs = 'offline'; util = 0; temp = 31 + (g % 4) }
    if (i === 5 && g === 3) { gs = 'failed'; xid = 79 }
    if (i === 46 && g === 6) { gs = 'failed'; xid = 48 }
    if (i === 11 && (g === 2 || g === 5)) { gs = 'critical'; xid = 79 }
    if (i === 12 && g === 0) { gs = 'critical'; xid = 79 }
    if (i === 19 && g === 4) { gs = 'warning'; xid = 63 }
    if (i === 23 && (g === 1 || g === 7)) { gs = 'warning'; temp = 86 + g }
    if ((i === 27 || i === 28) && g >= 5) { gs = 'warning'; temp = 78 + g }
    gpus.push({ index: g, status: gs, temp_c: temp, utilization_pct: util, xid })
  }
  nodes.push({
    id: nodeId(i),
    cluster_id: CLUSTER_ID,
    hostname: nodeId(i),
    rack: rackOf(i),
    ib_leaf: leafOf(i),
    status,
    scheduler: job ? job.scheduler : (i % 3 === 0 ? 'kubernetes' : 'slurm'),
    gpu_model: 'NVIDIA H100 SXM 80GB',
    gpu_count: 8,
    gpus,
    drain_reason: o.drain_reason ?? null,
    rma_status: o.rma_status ?? 'none',
    job_id: job?.job_id ?? null,
    job_name: job?.job_name ?? null,
    job_user: job?.user ?? null,
    job_remaining_hours: job?.remaining ?? null,
  })
}

let evSeq = 0
const ev = (at, node, kind, severity, message, extra = {}) => ({
  id: 'evt-' + String(++evSeq).padStart(4, '0'),
  cluster_id: CLUSTER_ID,
  node_id: node,
  gpu_index: extra.gpu ?? null,
  kind,
  xid_code: extra.xid ?? null,
  severity,
  message,
  job_id: extra.job !== undefined ? extra.job : (nodes.find((n) => n.id === node)?.job_id ?? null),
  ib_leaf: extra.leaf ?? null,
  occurred_at: at,
})

const events = [
  ev('2026-12-21T09:12:00Z', 'gpu-03', 'job_start', 'info', 'slurm-482913 llm-70b-pretrain started on 16 nodes'),
  ev('2026-12-21T14:40:00Z', 'gpu-20', 'ecc', 'info', 'Corrected ECC count 3 on GPU 2 (below threshold)', { gpu: 2 }),
  ev('2026-12-21T22:05:00Z', 'gpu-35', 'thermal', 'info', 'GPU 5 inlet temperature 61C, within limits', { gpu: 5 }),
  ev('2026-12-22T03:30:00Z', 'gpu-44', 'ecc', 'info', 'Corrected ECC count 1 on GPU 0', { gpu: 0 }),

  ev('2026-12-21T18:22:00Z', 'gpu-05', 'xid', 'critical', 'XID 79: GPU has fallen off the bus (GPU 3)', { gpu: 3, xid: 79 }),
  ev('2026-12-22T05:47:00Z', 'gpu-05', 'xid', 'critical', 'XID 79: GPU has fallen off the bus (GPU 3) after reboot', { gpu: 3, xid: 79 }),
  ev('2026-12-22T06:10:00Z', 'gpu-05', 'drain', 'warning', 'Node drained by on-call: repeated XID 79 on GPU 3; queued for RMA', { gpu: 3, job: null }),

  ev('2026-12-22T20:41:00Z', 'gpu-11', 'xid', 'critical', 'XID 79: GPU has fallen off the bus (GPU 2)', { gpu: 2, xid: 79 }),
  ev('2026-12-22T20:43:00Z', 'gpu-11', 'xid', 'critical', 'XID 79: GPU has fallen off the bus (GPU 5)', { gpu: 5, xid: 79 }),
  ev('2026-12-22T20:52:00Z', 'gpu-12', 'xid', 'critical', 'XID 79: GPU has fallen off the bus (GPU 0)', { gpu: 0, xid: 79 }),
  ev('2026-12-22T20:44:00Z', 'gpu-11', 'job_failed', 'critical', 'slurm-482913 step 0 rank 82 lost: CUDA error', { job: 'slurm-482913' }),

  ev('2026-12-22T20:36:00Z', 'gpu-11', 'ib_flap', 'warning', 'ib0 port flapped 4 times in 5 min (leaf ib-leaf-02 port 11)', { leaf: 'ib-leaf-02' }),
  ev('2026-12-22T20:38:00Z', 'gpu-12', 'ib_link_down', 'critical', 'ib0 link down for 42 s (leaf ib-leaf-02 port 12)', { leaf: 'ib-leaf-02' }),
  ev('2026-12-22T20:47:00Z', 'gpu-11', 'ib_flap', 'warning', 'ib0 port flapped again; symbol error counter rising', { leaf: 'ib-leaf-02' }),
  ev('2026-12-22T20:49:00Z', 'gpu-12', 'ib_flap', 'warning', 'ib0 port flapped 3 times (leaf ib-leaf-02 port 12)', { leaf: 'ib-leaf-02' }),

  ev('2026-12-22T16:15:00Z', 'gpu-19', 'xid', 'warning', 'XID 63: ECC page retirement / row remapping event on GPU 4', { gpu: 4, xid: 63 }),
  ev('2026-12-22T19:02:00Z', 'gpu-19', 'ecc', 'warning', 'Uncorrectable ECC pending remap on GPU 4; remapped rows 7/512', { gpu: 4 }),

  ev('2026-12-22T21:20:00Z', 'gpu-23', 'thermal', 'warning', 'GPU 1 temperature 87C, approaching slowdown threshold 90C', { gpu: 1 }),
  ev('2026-12-22T21:26:00Z', 'gpu-23', 'thermal', 'warning', 'GPU 7 temperature 93C, clocks throttled', { gpu: 7 }),

  ev('2026-12-22T22:10:00Z', 'gpu-27', 'power', 'warning', 'Node power draw 9.8 kW, 12% above rack D baseline', {}),
  ev('2026-12-22T22:14:00Z', 'gpu-28', 'power', 'warning', 'Node power draw 10.1 kW, 15% above rack D baseline', {}),

  ev('2026-12-22T11:03:00Z', 'gpu-46', 'xid', 'critical', 'XID 48: double-bit ECC error on GPU 6', { gpu: 6, xid: 48, job: null }),
  ev('2026-12-22T11:15:00Z', 'gpu-46', 'drain', 'warning', 'Node drained: DBE on GPU 6; RMA scheduled', { gpu: 6, job: null }),

  ev('2026-12-22T12:00:00Z', 'gpu-38', 'drain', 'info', 'Node drained for scheduled firmware upgrade', { job: null }),
  ev('2026-12-22T08:30:00Z', 'gpu-40', 'drain', 'info', 'Node drained for PSU RMA', { job: null }),
]

const clusters = [{
  id: CLUSTER_ID,
  name: 'Aurora HPC/AI Cluster',
  description: 'Demo 48-node Slurm + Kubernetes GPU cluster, 8x NVIDIA H100 SXM per node, InfiniBand NDR fat tree with 6 leaf switches.',
  node_count: 48,
  gpu_count: 384,
  schedulers: ['slurm', 'kubernetes'],
  snapshot_at: SNAPSHOT_AT,
}]

const checklist = (done) => [
  { id: 'fabric', label: 'Reviewed InfiniBand fabric counters', done },
  { id: 'drained', label: 'Confirmed drained nodes and RMA queue', done },
  { id: 'jobs', label: 'Checked long-running training jobs', done },
]

const handoff_shifts = [
  { id: 'shift-2026-12-21-day', cluster_id: CLUSTER_ID, shift_label: 'Dec 21 day shift (06:00-14:00 ET)', outgoing_lead: 'R. Okafor', incoming_lead: 'S. Lindqvist', starts_at: '2026-12-21T11:00:00Z', ends_at: '2026-12-21T19:00:00Z', summary: 'llm-70b-pretrain started on gpu-01..gpu-16 (128 GPUs). No hardware faults. IB fabric clean.', notes: 'Baseline run. Watch checkpoint throughput on scratch filesystem.', checklist: checklist(true), brief_markdown: null },
  { id: 'shift-2026-12-21-evening', cluster_id: CLUSTER_ID, shift_label: 'Dec 21 evening shift (14:00-22:00 ET)', outgoing_lead: 'S. Lindqvist', incoming_lead: 'M. Haddad', starts_at: '2026-12-21T19:00:00Z', ends_at: '2026-12-22T03:00:00Z', summary: 'gpu-05 XID 79 on GPU 3 at 13:22 ET; node rebooted and returned to service. Corrected ECC noise on gpu-20.', notes: 'If gpu-05 throws XID 79 again, drain and queue RMA.', checklist: checklist(true), brief_markdown: null },
  { id: 'shift-2026-12-21-night', cluster_id: CLUSTER_ID, shift_label: 'Dec 21 night shift (22:00-06:00 ET)', outgoing_lead: 'M. Haddad', incoming_lead: 'R. Okafor', starts_at: '2026-12-22T03:00:00Z', ends_at: '2026-12-22T11:00:00Z', summary: 'gpu-05 repeated XID 79 on GPU 3 at 00:47 ET. Drained at 01:10 ET and queued for RMA.', notes: 'Vendor ticket open for gpu-05. gpu-40 PSU RMA scheduled for morning.', checklist: checklist(true), brief_markdown: null },
  { id: 'shift-2026-12-22-day', cluster_id: CLUSTER_ID, shift_label: 'Dec 22 day shift (06:00-14:00 ET)', outgoing_lead: 'R. Okafor', incoming_lead: 'S. Lindqvist', starts_at: '2026-12-22T11:00:00Z', ends_at: '2026-12-22T19:00:00Z', summary: 'gpu-46 DBE on GPU 6, drained, RMA scheduled. gpu-40 PSU replacement started. gpu-38 drained for firmware upgrade.', notes: 'Three nodes out (gpu-05, gpu-40, gpu-46). Capacity for large jobs is 45 nodes.', checklist: checklist(true), brief_markdown: null },
  { id: 'shift-2026-12-22-evening', cluster_id: CLUSTER_ID, shift_label: 'Dec 22 evening shift (14:00-22:00 ET, outgoing)', outgoing_lead: 'S. Lindqvist', incoming_lead: 'M. Haddad', starts_at: '2026-12-22T19:00:00Z', ends_at: '2026-12-23T03:00:00Z', summary: 'Outgoing shift in progress. XID 79 cluster on gpu-11/gpu-12 with ib-leaf-02 flaps since 15:36 ET.', notes: '', checklist: checklist(false), brief_markdown: null },
]

const incidents = [
  { id: 'inc-xid79-gpu-05', cluster_id: CLUSTER_ID, grouping_key: 'xid:79:gpu-05', title: 'XID 79 fallen off the bus on gpu-05', severity: 'P2', status: 'resolved', rule: 'xid_pattern', root_cause: 'GPU 3 hardware fault (PCIe link lost twice)', confidence: 0.9, affected_nodes: ['gpu-05'], affected_gpus: 8, blocked_jobs: [], gpu_hours_at_risk: 0, explanation: 'Repeated XID 79 on the same GPU; node drained and queued for RMA.', acknowledged_by: 'M. Haddad', acknowledged_at: '2026-12-22T05:55:00Z', resolved_at: '2026-12-22T06:10:00Z', notes: 'Vendor ticket opened.' },
  { id: 'inc-xid48-gpu-46', cluster_id: CLUSTER_ID, grouping_key: 'xid:48:gpu-46', title: 'XID 48 double-bit ECC on gpu-46', severity: 'P2', status: 'resolved', rule: 'xid_pattern', root_cause: 'GPU 6 HBM double-bit ECC error', confidence: 0.88, affected_nodes: ['gpu-46'], affected_gpus: 8, blocked_jobs: [], gpu_hours_at_risk: 0, explanation: 'DBE on GPU 6; node drained and RMA scheduled.', acknowledged_by: 'R. Okafor', acknowledged_at: '2026-12-22T11:08:00Z', resolved_at: '2026-12-22T11:15:00Z', notes: 'RMA scheduled for Dec 23.' },
  { id: 'inc-xid79-rack-b', cluster_id: CLUSTER_ID, grouping_key: 'xid:79:rack-B', title: 'XID 79 pattern across gpu-11 and gpu-12', severity: 'P1', status: 'acknowledged', rule: 'xid_pattern', root_cause: 'Likely ib-leaf-02 instability cascading into GPU resets', confidence: 0.74, affected_nodes: ['gpu-11', 'gpu-12'], affected_gpus: 16, blocked_jobs: ['slurm-482913'], gpu_hours_at_risk: 144, explanation: 'Three XID 79 events on two rack B nodes within 11 minutes.', acknowledged_by: 'S. Lindqvist', acknowledged_at: '2026-12-22T21:05:00Z', resolved_at: null, notes: 'Asked fabric team to check ib-leaf-02 port counters.' },
]

const diagnostic_uploads = [
  { id: 'diag-gpu-05-nvidia-bug-report', cluster_id: CLUSTER_ID, node_id: 'gpu-05', incident_id: 'inc-xid79-gpu-05', filename: 'gpu-05-dmesg-xid79.log', content_type: 'text/plain', size_bytes: 172, content: 'NVRM: Xid (PCI:0000:5b:00): 79, pid=0, GPU has fallen off the bus.\nNVRM: GPU 0000:5b:00.0: RmInitAdapter failed!\nnvidia-smi: Unable to determine the device handle for GPU3\n', uploaded_by_name: 'M. Haddad' },
  { id: 'diag-ib-leaf-02-counters', cluster_id: CLUSTER_ID, node_id: 'gpu-12', incident_id: 'inc-xid79-rack-b', filename: 'ib-leaf-02-port-counters.txt', content_type: 'text/plain', size_bytes: 150, content: 'ib-leaf-02 port 11: link_downed=7 symbol_errors=18422\nib-leaf-02 port 12: link_downed=5 symbol_errors=15310\nib-leaf-02 port 13: link_downed=0 symbol_errors=12\n', uploaded_by_name: 'S. Lindqvist' },
]

const dataset = { clusters, nodes, telemetry_events: events, incidents, handoff_shifts, diagnostic_uploads, jobs }
writeFileSync(new URL('../src/data/demo-dataset.json', import.meta.url), JSON.stringify(dataset, null, 2) + '\n')

const q = (v) => {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'number') return String(v)
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  return "'" + String(v).replace(/'/g, "''") + "'"
}
const arr = (a) => a.length ? 'array[' + a.map(q).join(', ') + ']::text[]' : "'{}'::text[]"
const json = (v) => q(JSON.stringify(v)) + '::jsonb'

const out = []
out.push('-- Handoff Board demo seed: 48-node / 384-GPU Slurm + Kubernetes HPC/AI cluster.')
out.push('-- Generated by scripts/generate-dataset.mjs (same data as src/data/demo-dataset.json).')
out.push('-- Idempotent: every insert uses ON CONFLICT DO NOTHING, so re-running is safe.')
out.push('-- Local:    aws amplifygen3 local backend seed')
out.push('-- Deployed: aws amplifygen3 backend seed --env preview   (deploy never runs seed.sql)')
out.push('')
out.push('insert into public.clusters (id, name, description, node_count, gpu_count, schedulers, snapshot_at, is_demo) values')
out.push(clusters.map((c) => `  (${q(c.id)}, ${q(c.name)}, ${q(c.description)}, ${c.node_count}, ${c.gpu_count}, ${arr(c.schedulers)}, ${q(c.snapshot_at)}, true)`).join(',\n'))
out.push('on conflict (id) do nothing;')
out.push('')
out.push('insert into public.nodes (id, cluster_id, hostname, rack, ib_leaf, status, scheduler, gpu_model, gpu_count, gpus, drain_reason, rma_status, job_id, job_name, job_user, job_remaining_hours, is_demo) values')
out.push(nodes.map((n) => `  (${q(n.id)}, ${q(n.cluster_id)}, ${q(n.hostname)}, ${q(n.rack)}, ${q(n.ib_leaf)}, ${q(n.status)}, ${q(n.scheduler)}, ${q(n.gpu_model)}, ${n.gpu_count}, ${json(n.gpus)}, ${q(n.drain_reason)}, ${q(n.rma_status)}, ${q(n.job_id)}, ${q(n.job_name)}, ${q(n.job_user)}, ${q(n.job_remaining_hours)}, true)`).join(',\n'))
out.push('on conflict (id) do nothing;')
out.push('')
out.push('insert into public.telemetry_events (id, cluster_id, node_id, gpu_index, kind, xid_code, severity, message, job_id, ib_leaf, occurred_at, is_demo) values')
out.push(events.map((e) => `  (${q(e.id)}, ${q(e.cluster_id)}, ${q(e.node_id)}, ${q(e.gpu_index)}, ${q(e.kind)}, ${q(e.xid_code)}, ${q(e.severity)}, ${q(e.message)}, ${q(e.job_id)}, ${q(e.ib_leaf)}, ${q(e.occurred_at)}, true)`).join(',\n'))
out.push('on conflict (id) do nothing;')
out.push('')
out.push('insert into public.incidents (id, cluster_id, grouping_key, title, severity, status, rule, root_cause, confidence, affected_nodes, affected_gpus, blocked_jobs, gpu_hours_at_risk, explanation, acknowledged_by, acknowledged_at, resolved_at, notes, is_demo) values')
out.push(incidents.map((x) => `  (${q(x.id)}, ${q(x.cluster_id)}, ${q(x.grouping_key)}, ${q(x.title)}, ${q(x.severity)}, ${q(x.status)}, ${q(x.rule)}, ${q(x.root_cause)}, ${x.confidence}, ${arr(x.affected_nodes)}, ${x.affected_gpus}, ${arr(x.blocked_jobs)}, ${x.gpu_hours_at_risk}, ${q(x.explanation)}, ${q(x.acknowledged_by)}, ${q(x.acknowledged_at)}, ${q(x.resolved_at)}, ${q(x.notes)}, true)`).join(',\n'))
out.push('on conflict (id) do nothing;')
out.push('')
out.push('insert into public.handoff_shifts (id, cluster_id, shift_label, outgoing_lead, incoming_lead, starts_at, ends_at, summary, notes, checklist, brief_markdown, is_demo) values')
out.push(handoff_shifts.map((s) => `  (${q(s.id)}, ${q(s.cluster_id)}, ${q(s.shift_label)}, ${q(s.outgoing_lead)}, ${q(s.incoming_lead)}, ${q(s.starts_at)}, ${q(s.ends_at)}, ${q(s.summary)}, ${q(s.notes)}, ${json(s.checklist)}, ${q(s.brief_markdown)}, true)`).join(',\n'))
out.push('on conflict (id) do nothing;')
out.push('')
out.push('insert into public.diagnostic_uploads (id, cluster_id, node_id, incident_id, filename, content_type, size_bytes, content, uploaded_by_name, is_demo) values')
out.push(diagnostic_uploads.map((d) => `  (${q(d.id)}, ${q(d.cluster_id)}, ${q(d.node_id)}, ${q(d.incident_id)}, ${q(d.filename)}, ${q(d.content_type)}, ${d.size_bytes}, ${q(d.content)}, ${q(d.uploaded_by_name)}, true)`).join(',\n'))
out.push('on conflict (id) do nothing;')
out.push('')
writeFileSync(new URL('../seed.sql', import.meta.url), out.join('\n'))
console.log('nodes', nodes.length, 'gpus', nodes.length * 8, 'events', events.length, 'shifts', handoff_shifts.length)
