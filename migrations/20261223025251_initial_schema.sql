-- Handoff Board: initial schema (AWS Amplify Gen 3 backend: managed Postgres 17 + Data API + RLS).
--
-- Access model:
--   anon          : SELECT only, and only rows flagged is_demo = true (the seeded demo cluster).
--                   Judges explore the live app with zero login.
--   authenticated : team members. Read everything; acknowledge / update / resolve incidents;
--                   insert + update incidents and telemetry (simulated incidents); save shift
--                   handoff notes; upload diagnostic logs. Nothing is deletable through the Data API,
--                   so the shared demo data cannot be wiped by a signed-in visitor.
--
-- Amplify Gen 3 has no managed file-storage / bucket commands (storage is an `s3` integration for an
-- existing bucket, reachable only from server code). Diagnostic logs are therefore stored as text in
-- public.diagnostic_uploads behind the same grants + RLS as every other table.

-- ---------------------------------------------------------------------------
-- clusters
-- ---------------------------------------------------------------------------
create table public.clusters (
  id           text primary key,
  name         text not null,
  description  text,
  node_count   integer not null check (node_count >= 0),
  gpu_count    integer not null check (gpu_count >= 0),
  schedulers   text[] not null default '{}',
  snapshot_at  timestamptz not null default now(),
  is_demo      boolean not null default false,
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- nodes (one row per GPU node; per-GPU state lives in the gpus jsonb array)
-- ---------------------------------------------------------------------------
create table public.nodes (
  id                   text primary key,
  cluster_id           text not null references public.clusters (id) on delete cascade,
  hostname             text not null,
  rack                 text not null,
  ib_leaf              text not null,
  status               text not null default 'healthy'
                         check (status in ('healthy', 'warning', 'critical', 'drained', 'maintenance')),
  scheduler            text not null default 'slurm' check (scheduler in ('slurm', 'kubernetes')),
  gpu_model            text not null default 'NVIDIA H100 SXM 80GB',
  gpu_count            integer not null default 8 check (gpu_count > 0),
  gpus                 jsonb not null default '[]'::jsonb,
  drain_reason         text,
  rma_status           text not null default 'none'
                         check (rma_status in ('none', 'queued', 'scheduled', 'in_progress', 'replaced')),
  job_id               text,
  job_name             text,
  job_user             text,
  job_remaining_hours  numeric(8, 2),
  is_demo              boolean not null default false,
  updated_at           timestamptz not null default now(),
  updated_by           text
);
create index nodes_cluster_id_idx on public.nodes (cluster_id);
create index nodes_ib_leaf_idx on public.nodes (ib_leaf);
create index nodes_rack_idx on public.nodes (rack);

-- ---------------------------------------------------------------------------
-- telemetry_events
-- ---------------------------------------------------------------------------
create table public.telemetry_events (
  id           text primary key default gen_random_uuid()::text,
  cluster_id   text not null references public.clusters (id) on delete cascade,
  node_id      text not null references public.nodes (id) on delete cascade,
  gpu_index    integer check (gpu_index between 0 and 15),
  kind         text not null check (kind in ('xid', 'ecc', 'thermal', 'power', 'ib_flap', 'ib_link_down',
                                            'nccl_hang', 'drain', 'job_start', 'job_failed', 'recovered')),
  xid_code     integer,
  severity     text not null default 'info' check (severity in ('info', 'warning', 'critical')),
  message      text not null,
  job_id       text,
  ib_leaf      text,
  occurred_at  timestamptz not null default now(),
  is_demo      boolean not null default false,
  created_by   text default auth.uid()
);
create index telemetry_events_cluster_id_idx on public.telemetry_events (cluster_id);
create index telemetry_events_node_id_idx on public.telemetry_events (node_id);
create index telemetry_events_occurred_at_idx on public.telemetry_events (occurred_at desc);
create index telemetry_events_created_by_idx on public.telemetry_events (created_by);

-- ---------------------------------------------------------------------------
-- incidents (persisted workflow state for the engine's deterministic groups)
-- ---------------------------------------------------------------------------
create table public.incidents (
  id                  text primary key default gen_random_uuid()::text,
  cluster_id          text not null references public.clusters (id) on delete cascade,
  grouping_key        text not null,
  title               text not null,
  severity            text not null check (severity in ('P1', 'P2', 'P3')),
  status              text not null default 'open' check (status in ('open', 'acknowledged', 'resolved')),
  rule                text,
  root_cause          text,
  confidence          numeric(4, 3) check (confidence between 0 and 1),
  affected_nodes      text[] not null default '{}',
  affected_gpus       integer not null default 0,
  blocked_jobs        text[] not null default '{}',
  gpu_hours_at_risk   numeric(10, 2) not null default 0,
  explanation         text,
  acknowledged_by     text,
  acknowledged_at     timestamptz,
  resolved_at         timestamptz,
  notes               text,
  is_demo             boolean not null default false,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  updated_by          text default auth.uid(),
  unique (cluster_id, grouping_key)
);
create index incidents_cluster_id_idx on public.incidents (cluster_id);
create index incidents_status_idx on public.incidents (status);

-- ---------------------------------------------------------------------------
-- handoff_shifts
-- ---------------------------------------------------------------------------
create table public.handoff_shifts (
  id              text primary key default gen_random_uuid()::text,
  cluster_id      text not null references public.clusters (id) on delete cascade,
  shift_label     text not null,
  outgoing_lead   text,
  incoming_lead   text,
  starts_at       timestamptz not null,
  ends_at         timestamptz,
  summary         text,
  notes           text,
  checklist       jsonb not null default '[]'::jsonb,
  brief_markdown  text,
  is_demo         boolean not null default false,
  created_by      text default auth.uid(),
  updated_at      timestamptz not null default now()
);
create index handoff_shifts_cluster_id_idx on public.handoff_shifts (cluster_id);
create index handoff_shifts_starts_at_idx on public.handoff_shifts (starts_at desc);
create index handoff_shifts_created_by_idx on public.handoff_shifts (created_by);

-- ---------------------------------------------------------------------------
-- diagnostic_uploads (diagnostic log bundles, stored as text; see header note)
-- ---------------------------------------------------------------------------
create table public.diagnostic_uploads (
  id                text primary key default gen_random_uuid()::text,
  cluster_id        text not null references public.clusters (id) on delete cascade,
  node_id           text references public.nodes (id) on delete set null,
  incident_id       text references public.incidents (id) on delete set null,
  filename          text not null check (char_length(filename) between 1 and 255),
  content_type      text not null default 'text/plain',
  size_bytes        integer not null default 0 check (size_bytes between 0 and 1048576),
  content           text not null check (octet_length(content) <= 1048576),
  uploaded_by       text default auth.uid(),
  uploaded_by_name  text,
  is_demo           boolean not null default false,
  created_at        timestamptz not null default now()
);
create index diagnostic_uploads_cluster_id_idx on public.diagnostic_uploads (cluster_id);
create index diagnostic_uploads_node_id_idx on public.diagnostic_uploads (node_id);
create index diagnostic_uploads_incident_id_idx on public.diagnostic_uploads (incident_id);
create index diagnostic_uploads_uploaded_by_idx on public.diagnostic_uploads (uploaded_by);

-- ---------------------------------------------------------------------------
-- Row level security (enabled by default on new tables; stated explicitly)
-- ---------------------------------------------------------------------------
alter table public.clusters           enable row level security;
alter table public.nodes              enable row level security;
alter table public.telemetry_events   enable row level security;
alter table public.incidents          enable row level security;
alter table public.handoff_shifts     enable row level security;
alter table public.diagnostic_uploads enable row level security;

-- anon: read-only access to the demo cluster rows only.
create policy "clusters_anon_read_demo" on public.clusters
  for select to anon using (is_demo);
create policy "nodes_anon_read_demo" on public.nodes
  for select to anon using (is_demo);
create policy "telemetry_events_anon_read_demo" on public.telemetry_events
  for select to anon using (is_demo);
create policy "incidents_anon_read_demo" on public.incidents
  for select to anon using (is_demo);
create policy "handoff_shifts_anon_read_demo" on public.handoff_shifts
  for select to anon using (is_demo);
create policy "diagnostic_uploads_anon_read_demo" on public.diagnostic_uploads
  for select to anon using (is_demo);

-- authenticated: team members read the shared board.
create policy "clusters_team_read" on public.clusters
  for select to authenticated using (true);
create policy "nodes_team_read" on public.nodes
  for select to authenticated using (true);
create policy "telemetry_events_team_read" on public.telemetry_events
  for select to authenticated using (true);
create policy "incidents_team_read" on public.incidents
  for select to authenticated using (true);
create policy "handoff_shifts_team_read" on public.handoff_shifts
  for select to authenticated using (true);
create policy "diagnostic_uploads_team_read" on public.diagnostic_uploads
  for select to authenticated using (true);

-- authenticated: team writes. UPDATE policies need the SELECT policy above.
create policy "nodes_team_update" on public.nodes
  for update to authenticated using (true) with check (true);

create policy "telemetry_events_team_insert" on public.telemetry_events
  for insert to authenticated
  with check (created_by is null or created_by = (select auth.uid()));

create policy "incidents_team_insert" on public.incidents
  for insert to authenticated with check (true);
create policy "incidents_team_update" on public.incidents
  for update to authenticated using (true) with check (true);

create policy "handoff_shifts_team_insert" on public.handoff_shifts
  for insert to authenticated
  with check (created_by is null or created_by = (select auth.uid()));
create policy "handoff_shifts_team_update" on public.handoff_shifts
  for update to authenticated using (true) with check (true);

-- A team member can only upload logs as themselves.
create policy "diagnostic_uploads_team_insert" on public.diagnostic_uploads
  for insert to authenticated
  with check (uploaded_by = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Grants: the Data API reaches a table only after a grant; RLS then filters rows.
-- ---------------------------------------------------------------------------
grant select on public.clusters, public.nodes, public.telemetry_events, public.incidents,
  public.handoff_shifts, public.diagnostic_uploads to anon;

grant select on public.clusters, public.nodes, public.telemetry_events, public.incidents,
  public.handoff_shifts, public.diagnostic_uploads to authenticated;

-- Team members may change operational columns only (never ids, is_demo or cluster membership).
grant update (status, drain_reason, rma_status, updated_at, updated_by) on public.nodes to authenticated;
grant insert (id, cluster_id, node_id, gpu_index, kind, xid_code, severity, message, job_id, ib_leaf, occurred_at)
  on public.telemetry_events to authenticated;
grant insert (id, cluster_id, grouping_key, title, severity, status, rule, root_cause, confidence, affected_nodes,
  affected_gpus, blocked_jobs, gpu_hours_at_risk, explanation, acknowledged_by, acknowledged_at, resolved_at, notes)
  on public.incidents to authenticated;
grant update (title, severity, status, root_cause, confidence, affected_nodes, affected_gpus, blocked_jobs,
  gpu_hours_at_risk, explanation, acknowledged_by, acknowledged_at, resolved_at, notes, updated_at, updated_by)
  on public.incidents to authenticated;
grant insert (id, cluster_id, shift_label, outgoing_lead, incoming_lead, starts_at, ends_at, summary, notes,
  checklist, brief_markdown) on public.handoff_shifts to authenticated;
grant update (shift_label, outgoing_lead, incoming_lead, ends_at, summary, notes, checklist, brief_markdown,
  updated_at) on public.handoff_shifts to authenticated;
grant insert (cluster_id, node_id, incident_id, filename, content_type, size_bytes, content, uploaded_by_name)
  on public.diagnostic_uploads to authenticated;

-- ---------------------------------------------------------------------------
-- The seeded demo cluster is reference data the deployed app needs, and deploy
-- never runs seed.sql, so it is inserted here too (idempotent). seed.sql repeats
-- the same rows with ON CONFLICT DO NOTHING for local re-seeding.
-- ---------------------------------------------------------------------------
insert into public.clusters (id, name, description, node_count, gpu_count, schedulers, snapshot_at, is_demo) values
  ('aurora-hpc', 'Aurora HPC/AI Cluster', 'Demo 48-node Slurm + Kubernetes GPU cluster, 8x NVIDIA H100 SXM per node, InfiniBand NDR fat tree with 6 leaf switches.', 48, 384, array['slurm', 'kubernetes']::text[], '2026-12-22T23:00:00Z', true)
on conflict (id) do nothing;

insert into public.nodes (id, cluster_id, hostname, rack, ib_leaf, status, scheduler, gpu_model, gpu_count, gpus, drain_reason, rma_status, job_id, job_name, job_user, job_remaining_hours, is_demo) values
  ('gpu-01', 'aurora-hpc', 'gpu-01', 'rack-A', 'ib-leaf-01', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":89,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":85,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":96,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":92,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":88,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":84,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":95,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":91,"xid":null}]'::jsonb, null, 'none', 'slurm-482913', 'llm-70b-pretrain', 'nlp-team', 36, true),
  ('gpu-02', 'aurora-hpc', 'gpu-02', 'rack-A', 'ib-leaf-01', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":94,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":90,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":86,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":97,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":93,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":89,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":85,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":96,"xid":null}]'::jsonb, null, 'none', 'slurm-482913', 'llm-70b-pretrain', 'nlp-team', 36, true),
  ('gpu-03', 'aurora-hpc', 'gpu-03', 'rack-A', 'ib-leaf-01', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":84,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":95,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":91,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":87,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":98,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":94,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":90,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":86,"xid":null}]'::jsonb, null, 'none', 'slurm-482913', 'llm-70b-pretrain', 'nlp-team', 36, true),
  ('gpu-04', 'aurora-hpc', 'gpu-04', 'rack-A', 'ib-leaf-01', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":89,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":85,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":96,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":92,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":88,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":84,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":95,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":91,"xid":null}]'::jsonb, null, 'none', 'slurm-482913', 'llm-70b-pretrain', 'nlp-team', 36, true),
  ('gpu-05', 'aurora-hpc', 'gpu-05', 'rack-A', 'ib-leaf-01', 'drained', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"offline","temp_c":31,"utilization_pct":0,"xid":null},{"index":1,"status":"offline","temp_c":32,"utilization_pct":0,"xid":null},{"index":2,"status":"offline","temp_c":33,"utilization_pct":0,"xid":null},{"index":3,"status":"failed","temp_c":34,"utilization_pct":0,"xid":79},{"index":4,"status":"offline","temp_c":31,"utilization_pct":0,"xid":null},{"index":5,"status":"offline","temp_c":32,"utilization_pct":0,"xid":null},{"index":6,"status":"offline","temp_c":33,"utilization_pct":0,"xid":null},{"index":7,"status":"offline","temp_c":34,"utilization_pct":0,"xid":null}]'::jsonb, 'XID 79: GPU 3 fallen off the bus (repeated twice in 24h)', 'queued', null, null, null, null, true),
  ('gpu-06', 'aurora-hpc', 'gpu-06', 'rack-A', 'ib-leaf-01', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":84,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":95,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":91,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":87,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":98,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":94,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":90,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":86,"xid":null}]'::jsonb, null, 'none', 'slurm-482913', 'llm-70b-pretrain', 'nlp-team', 36, true),
  ('gpu-07', 'aurora-hpc', 'gpu-07', 'rack-A', 'ib-leaf-01', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":89,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":85,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":96,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":92,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":88,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":84,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":95,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":91,"xid":null}]'::jsonb, null, 'none', 'slurm-482913', 'llm-70b-pretrain', 'nlp-team', 36, true),
  ('gpu-08', 'aurora-hpc', 'gpu-08', 'rack-A', 'ib-leaf-01', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":94,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":90,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":86,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":97,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":93,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":89,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":85,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":96,"xid":null}]'::jsonb, null, 'none', 'slurm-482913', 'llm-70b-pretrain', 'nlp-team', 36, true),
  ('gpu-09', 'aurora-hpc', 'gpu-09', 'rack-B', 'ib-leaf-02', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":84,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":95,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":91,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":87,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":98,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":94,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":90,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":86,"xid":null}]'::jsonb, null, 'none', 'slurm-482913', 'llm-70b-pretrain', 'nlp-team', 36, true),
  ('gpu-10', 'aurora-hpc', 'gpu-10', 'rack-B', 'ib-leaf-02', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":89,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":85,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":96,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":92,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":88,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":84,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":95,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":91,"xid":null}]'::jsonb, null, 'none', 'slurm-482913', 'llm-70b-pretrain', 'nlp-team', 36, true),
  ('gpu-11', 'aurora-hpc', 'gpu-11', 'rack-B', 'ib-leaf-02', 'critical', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":94,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":90,"xid":null},{"index":2,"status":"critical","temp_c":65,"utilization_pct":86,"xid":79},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":97,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":93,"xid":null},{"index":5,"status":"critical","temp_c":60,"utilization_pct":89,"xid":79},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":85,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":96,"xid":null}]'::jsonb, null, 'none', 'slurm-482913', 'llm-70b-pretrain', 'nlp-team', 36, true),
  ('gpu-12', 'aurora-hpc', 'gpu-12', 'rack-B', 'ib-leaf-02', 'critical', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"critical","temp_c":52,"utilization_pct":84,"xid":79},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":95,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":91,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":87,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":98,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":94,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":90,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":86,"xid":null}]'::jsonb, null, 'none', 'slurm-482913', 'llm-70b-pretrain', 'nlp-team', 36, true),
  ('gpu-13', 'aurora-hpc', 'gpu-13', 'rack-B', 'ib-leaf-02', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":89,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":85,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":96,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":92,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":88,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":84,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":95,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":91,"xid":null}]'::jsonb, null, 'none', 'slurm-482913', 'llm-70b-pretrain', 'nlp-team', 36, true),
  ('gpu-14', 'aurora-hpc', 'gpu-14', 'rack-B', 'ib-leaf-02', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":94,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":90,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":86,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":97,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":93,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":89,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":85,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":96,"xid":null}]'::jsonb, null, 'none', 'slurm-482913', 'llm-70b-pretrain', 'nlp-team', 36, true),
  ('gpu-15', 'aurora-hpc', 'gpu-15', 'rack-B', 'ib-leaf-02', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":84,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":95,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":91,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":87,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":98,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":94,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":90,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":86,"xid":null}]'::jsonb, null, 'none', 'slurm-482913', 'llm-70b-pretrain', 'nlp-team', 36, true),
  ('gpu-16', 'aurora-hpc', 'gpu-16', 'rack-B', 'ib-leaf-02', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":89,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":85,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":96,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":92,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":88,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":84,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":95,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":91,"xid":null}]'::jsonb, null, 'none', 'slurm-482913', 'llm-70b-pretrain', 'nlp-team', 36, true),
  ('gpu-17', 'aurora-hpc', 'gpu-17', 'rack-C', 'ib-leaf-03', 'healthy', 'kubernetes', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":94,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":90,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":86,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":97,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":93,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":89,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":85,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":96,"xid":null}]'::jsonb, null, 'none', 'k8s-train-aurora-7f3c', 'aurora-moe-finetune', 'research-moe', 9, true),
  ('gpu-18', 'aurora-hpc', 'gpu-18', 'rack-C', 'ib-leaf-03', 'healthy', 'kubernetes', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":84,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":95,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":91,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":87,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":98,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":94,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":90,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":86,"xid":null}]'::jsonb, null, 'none', 'k8s-train-aurora-7f3c', 'aurora-moe-finetune', 'research-moe', 9, true),
  ('gpu-19', 'aurora-hpc', 'gpu-19', 'rack-C', 'ib-leaf-03', 'warning', 'kubernetes', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":89,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":85,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":96,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":92,"xid":null},{"index":4,"status":"warning","temp_c":57,"utilization_pct":88,"xid":63},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":84,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":95,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":91,"xid":null}]'::jsonb, null, 'none', 'k8s-train-aurora-7f3c', 'aurora-moe-finetune', 'research-moe', 9, true),
  ('gpu-20', 'aurora-hpc', 'gpu-20', 'rack-C', 'ib-leaf-03', 'healthy', 'kubernetes', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":94,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":90,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":86,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":97,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":93,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":89,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":85,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":96,"xid":null}]'::jsonb, null, 'none', 'k8s-train-aurora-7f3c', 'aurora-moe-finetune', 'research-moe', 9, true),
  ('gpu-21', 'aurora-hpc', 'gpu-21', 'rack-C', 'ib-leaf-03', 'healthy', 'kubernetes', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":84,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":95,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":91,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":87,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":98,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":94,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":90,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":86,"xid":null}]'::jsonb, null, 'none', 'k8s-train-aurora-7f3c', 'aurora-moe-finetune', 'research-moe', 9, true),
  ('gpu-22', 'aurora-hpc', 'gpu-22', 'rack-C', 'ib-leaf-03', 'healthy', 'kubernetes', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":89,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":85,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":96,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":92,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":88,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":84,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":95,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":91,"xid":null}]'::jsonb, null, 'none', 'k8s-train-aurora-7f3c', 'aurora-moe-finetune', 'research-moe', 9, true),
  ('gpu-23', 'aurora-hpc', 'gpu-23', 'rack-C', 'ib-leaf-03', 'warning', 'kubernetes', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":94,"xid":null},{"index":1,"status":"warning","temp_c":87,"utilization_pct":90,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":86,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":97,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":93,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":89,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":85,"xid":null},{"index":7,"status":"warning","temp_c":93,"utilization_pct":96,"xid":null}]'::jsonb, null, 'none', 'k8s-train-aurora-7f3c', 'aurora-moe-finetune', 'research-moe', 9, true),
  ('gpu-24', 'aurora-hpc', 'gpu-24', 'rack-C', 'ib-leaf-03', 'healthy', 'kubernetes', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":84,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":95,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":91,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":87,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":98,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":94,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":90,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":86,"xid":null}]'::jsonb, null, 'none', 'k8s-train-aurora-7f3c', 'aurora-moe-finetune', 'research-moe', 9, true),
  ('gpu-25', 'aurora-hpc', 'gpu-25', 'rack-D', 'ib-leaf-04', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":89,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":85,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":96,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":92,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":88,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":84,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":95,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":91,"xid":null}]'::jsonb, null, 'none', 'slurm-482977', 'vision-vit-h-train', 'cv-lab', 5, true),
  ('gpu-26', 'aurora-hpc', 'gpu-26', 'rack-D', 'ib-leaf-04', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":94,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":90,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":86,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":97,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":93,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":89,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":85,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":96,"xid":null}]'::jsonb, null, 'none', 'slurm-482977', 'vision-vit-h-train', 'cv-lab', 5, true),
  ('gpu-27', 'aurora-hpc', 'gpu-27', 'rack-D', 'ib-leaf-04', 'warning', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":84,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":95,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":91,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":87,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":98,"xid":null},{"index":5,"status":"warning","temp_c":83,"utilization_pct":94,"xid":null},{"index":6,"status":"warning","temp_c":84,"utilization_pct":90,"xid":null},{"index":7,"status":"warning","temp_c":85,"utilization_pct":86,"xid":null}]'::jsonb, null, 'none', 'slurm-482977', 'vision-vit-h-train', 'cv-lab', 5, true),
  ('gpu-28', 'aurora-hpc', 'gpu-28', 'rack-D', 'ib-leaf-04', 'warning', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":89,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":85,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":96,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":92,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":88,"xid":null},{"index":5,"status":"warning","temp_c":83,"utilization_pct":84,"xid":null},{"index":6,"status":"warning","temp_c":84,"utilization_pct":95,"xid":null},{"index":7,"status":"warning","temp_c":85,"utilization_pct":91,"xid":null}]'::jsonb, null, 'none', 'slurm-482977', 'vision-vit-h-train', 'cv-lab', 5, true),
  ('gpu-29', 'aurora-hpc', 'gpu-29', 'rack-D', 'ib-leaf-04', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":94,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":90,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":86,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":97,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":93,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":89,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":85,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":96,"xid":null}]'::jsonb, null, 'none', 'slurm-482977', 'vision-vit-h-train', 'cv-lab', 5, true),
  ('gpu-30', 'aurora-hpc', 'gpu-30', 'rack-D', 'ib-leaf-04', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":84,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":95,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":91,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":87,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":98,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":94,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":90,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":86,"xid":null}]'::jsonb, null, 'none', 'slurm-482977', 'vision-vit-h-train', 'cv-lab', 5, true),
  ('gpu-31', 'aurora-hpc', 'gpu-31', 'rack-D', 'ib-leaf-04', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":0,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":0,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":0,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":0,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":0,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":0,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":0,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":0,"xid":null}]'::jsonb, null, 'none', null, null, null, null, true),
  ('gpu-32', 'aurora-hpc', 'gpu-32', 'rack-D', 'ib-leaf-04', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":0,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":0,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":0,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":0,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":0,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":0,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":0,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":0,"xid":null}]'::jsonb, null, 'none', null, null, null, null, true),
  ('gpu-33', 'aurora-hpc', 'gpu-33', 'rack-E', 'ib-leaf-05', 'healthy', 'kubernetes', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":84,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":95,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":91,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":87,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":98,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":94,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":90,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":86,"xid":null}]'::jsonb, null, 'none', 'k8s-infer-serve-2b91', 'llm-serve-replicas', 'serving', 72, true),
  ('gpu-34', 'aurora-hpc', 'gpu-34', 'rack-E', 'ib-leaf-05', 'healthy', 'kubernetes', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":89,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":85,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":96,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":92,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":88,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":84,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":95,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":91,"xid":null}]'::jsonb, null, 'none', 'k8s-infer-serve-2b91', 'llm-serve-replicas', 'serving', 72, true),
  ('gpu-35', 'aurora-hpc', 'gpu-35', 'rack-E', 'ib-leaf-05', 'healthy', 'kubernetes', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":94,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":90,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":86,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":97,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":93,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":89,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":85,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":96,"xid":null}]'::jsonb, null, 'none', 'k8s-infer-serve-2b91', 'llm-serve-replicas', 'serving', 72, true),
  ('gpu-36', 'aurora-hpc', 'gpu-36', 'rack-E', 'ib-leaf-05', 'healthy', 'kubernetes', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":84,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":95,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":91,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":87,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":98,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":94,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":90,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":86,"xid":null}]'::jsonb, null, 'none', 'k8s-infer-serve-2b91', 'llm-serve-replicas', 'serving', 72, true),
  ('gpu-37', 'aurora-hpc', 'gpu-37', 'rack-E', 'ib-leaf-05', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":0,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":0,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":0,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":0,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":0,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":0,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":0,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":0,"xid":null}]'::jsonb, null, 'none', null, null, null, null, true),
  ('gpu-38', 'aurora-hpc', 'gpu-38', 'rack-E', 'ib-leaf-05', 'drained', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"offline","temp_c":31,"utilization_pct":0,"xid":null},{"index":1,"status":"offline","temp_c":32,"utilization_pct":0,"xid":null},{"index":2,"status":"offline","temp_c":33,"utilization_pct":0,"xid":null},{"index":3,"status":"offline","temp_c":34,"utilization_pct":0,"xid":null},{"index":4,"status":"offline","temp_c":31,"utilization_pct":0,"xid":null},{"index":5,"status":"offline","temp_c":32,"utilization_pct":0,"xid":null},{"index":6,"status":"offline","temp_c":33,"utilization_pct":0,"xid":null},{"index":7,"status":"offline","temp_c":34,"utilization_pct":0,"xid":null}]'::jsonb, 'Scheduled firmware + driver upgrade (550.x -> 560.x)', 'none', null, null, null, null, true),
  ('gpu-39', 'aurora-hpc', 'gpu-39', 'rack-E', 'ib-leaf-05', 'healthy', 'kubernetes', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":0,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":0,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":0,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":0,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":0,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":0,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":0,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":0,"xid":null}]'::jsonb, null, 'none', null, null, null, null, true),
  ('gpu-40', 'aurora-hpc', 'gpu-40', 'rack-E', 'ib-leaf-05', 'maintenance', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"offline","temp_c":31,"utilization_pct":0,"xid":null},{"index":1,"status":"offline","temp_c":32,"utilization_pct":0,"xid":null},{"index":2,"status":"offline","temp_c":33,"utilization_pct":0,"xid":null},{"index":3,"status":"offline","temp_c":34,"utilization_pct":0,"xid":null},{"index":4,"status":"offline","temp_c":31,"utilization_pct":0,"xid":null},{"index":5,"status":"offline","temp_c":32,"utilization_pct":0,"xid":null},{"index":6,"status":"offline","temp_c":33,"utilization_pct":0,"xid":null},{"index":7,"status":"offline","temp_c":34,"utilization_pct":0,"xid":null}]'::jsonb, 'RMA: PSU replacement in progress by datacenter techs', 'in_progress', null, null, null, null, true),
  ('gpu-41', 'aurora-hpc', 'gpu-41', 'rack-F', 'ib-leaf-06', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":94,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":90,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":86,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":97,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":93,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":89,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":85,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":96,"xid":null}]'::jsonb, null, 'none', 'slurm-483002', 'rlhf-reward-sweep', 'align-team', 14, true),
  ('gpu-42', 'aurora-hpc', 'gpu-42', 'rack-F', 'ib-leaf-06', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":84,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":95,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":91,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":87,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":98,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":94,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":90,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":86,"xid":null}]'::jsonb, null, 'none', 'slurm-483002', 'rlhf-reward-sweep', 'align-team', 14, true),
  ('gpu-43', 'aurora-hpc', 'gpu-43', 'rack-F', 'ib-leaf-06', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":89,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":85,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":96,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":92,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":88,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":84,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":95,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":91,"xid":null}]'::jsonb, null, 'none', 'slurm-483002', 'rlhf-reward-sweep', 'align-team', 14, true),
  ('gpu-44', 'aurora-hpc', 'gpu-44', 'rack-F', 'ib-leaf-06', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":94,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":90,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":86,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":97,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":93,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":89,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":85,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":96,"xid":null}]'::jsonb, null, 'none', 'slurm-483002', 'rlhf-reward-sweep', 'align-team', 14, true),
  ('gpu-45', 'aurora-hpc', 'gpu-45', 'rack-F', 'ib-leaf-06', 'healthy', 'kubernetes', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":0,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":0,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":0,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":0,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":0,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":0,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":0,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":0,"xid":null}]'::jsonb, null, 'none', null, null, null, null, true),
  ('gpu-46', 'aurora-hpc', 'gpu-46', 'rack-F', 'ib-leaf-06', 'drained', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"offline","temp_c":31,"utilization_pct":0,"xid":null},{"index":1,"status":"offline","temp_c":32,"utilization_pct":0,"xid":null},{"index":2,"status":"offline","temp_c":33,"utilization_pct":0,"xid":null},{"index":3,"status":"offline","temp_c":34,"utilization_pct":0,"xid":null},{"index":4,"status":"offline","temp_c":31,"utilization_pct":0,"xid":null},{"index":5,"status":"offline","temp_c":32,"utilization_pct":0,"xid":null},{"index":6,"status":"failed","temp_c":33,"utilization_pct":0,"xid":48},{"index":7,"status":"offline","temp_c":34,"utilization_pct":0,"xid":null}]'::jsonb, 'XID 48: double-bit ECC error on GPU 6', 'scheduled', null, null, null, null, true),
  ('gpu-47', 'aurora-hpc', 'gpu-47', 'rack-F', 'ib-leaf-06', 'healthy', 'slurm', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":59,"utilization_pct":0,"xid":null},{"index":1,"status":"healthy","temp_c":62,"utilization_pct":0,"xid":null},{"index":2,"status":"healthy","temp_c":65,"utilization_pct":0,"xid":null},{"index":3,"status":"healthy","temp_c":54,"utilization_pct":0,"xid":null},{"index":4,"status":"healthy","temp_c":57,"utilization_pct":0,"xid":null},{"index":5,"status":"healthy","temp_c":60,"utilization_pct":0,"xid":null},{"index":6,"status":"healthy","temp_c":63,"utilization_pct":0,"xid":null},{"index":7,"status":"healthy","temp_c":52,"utilization_pct":0,"xid":null}]'::jsonb, null, 'none', null, null, null, null, true),
  ('gpu-48', 'aurora-hpc', 'gpu-48', 'rack-F', 'ib-leaf-06', 'healthy', 'kubernetes', 'NVIDIA H100 SXM 80GB', 8, '[{"index":0,"status":"healthy","temp_c":52,"utilization_pct":0,"xid":null},{"index":1,"status":"healthy","temp_c":55,"utilization_pct":0,"xid":null},{"index":2,"status":"healthy","temp_c":58,"utilization_pct":0,"xid":null},{"index":3,"status":"healthy","temp_c":61,"utilization_pct":0,"xid":null},{"index":4,"status":"healthy","temp_c":64,"utilization_pct":0,"xid":null},{"index":5,"status":"healthy","temp_c":53,"utilization_pct":0,"xid":null},{"index":6,"status":"healthy","temp_c":56,"utilization_pct":0,"xid":null},{"index":7,"status":"healthy","temp_c":59,"utilization_pct":0,"xid":null}]'::jsonb, null, 'none', null, null, null, null, true)
on conflict (id) do nothing;

insert into public.telemetry_events (id, cluster_id, node_id, gpu_index, kind, xid_code, severity, message, job_id, ib_leaf, occurred_at, is_demo) values
  ('evt-0001', 'aurora-hpc', 'gpu-03', null, 'job_start', null, 'info', 'slurm-482913 llm-70b-pretrain started on 16 nodes', 'slurm-482913', null, '2026-12-21T09:12:00Z', true),
  ('evt-0002', 'aurora-hpc', 'gpu-20', 2, 'ecc', null, 'info', 'Corrected ECC count 3 on GPU 2 (below threshold)', 'k8s-train-aurora-7f3c', null, '2026-12-21T14:40:00Z', true),
  ('evt-0003', 'aurora-hpc', 'gpu-35', 5, 'thermal', null, 'info', 'GPU 5 inlet temperature 61C, within limits', 'k8s-infer-serve-2b91', null, '2026-12-21T22:05:00Z', true),
  ('evt-0004', 'aurora-hpc', 'gpu-44', 0, 'ecc', null, 'info', 'Corrected ECC count 1 on GPU 0', 'slurm-483002', null, '2026-12-22T03:30:00Z', true),
  ('evt-0005', 'aurora-hpc', 'gpu-05', 3, 'xid', 79, 'critical', 'XID 79: GPU has fallen off the bus (GPU 3)', null, null, '2026-12-21T18:22:00Z', true),
  ('evt-0006', 'aurora-hpc', 'gpu-05', 3, 'xid', 79, 'critical', 'XID 79: GPU has fallen off the bus (GPU 3) after reboot', null, null, '2026-12-22T05:47:00Z', true),
  ('evt-0007', 'aurora-hpc', 'gpu-05', 3, 'drain', null, 'warning', 'Node drained by on-call: repeated XID 79 on GPU 3; queued for RMA', null, null, '2026-12-22T06:10:00Z', true),
  ('evt-0008', 'aurora-hpc', 'gpu-11', 2, 'xid', 79, 'critical', 'XID 79: GPU has fallen off the bus (GPU 2)', 'slurm-482913', null, '2026-12-22T20:41:00Z', true),
  ('evt-0009', 'aurora-hpc', 'gpu-11', 5, 'xid', 79, 'critical', 'XID 79: GPU has fallen off the bus (GPU 5)', 'slurm-482913', null, '2026-12-22T20:43:00Z', true),
  ('evt-0010', 'aurora-hpc', 'gpu-12', 0, 'xid', 79, 'critical', 'XID 79: GPU has fallen off the bus (GPU 0)', 'slurm-482913', null, '2026-12-22T20:52:00Z', true),
  ('evt-0011', 'aurora-hpc', 'gpu-11', null, 'job_failed', null, 'critical', 'slurm-482913 step 0 rank 82 lost: CUDA error', 'slurm-482913', null, '2026-12-22T20:44:00Z', true),
  ('evt-0012', 'aurora-hpc', 'gpu-11', null, 'ib_flap', null, 'warning', 'ib0 port flapped 4 times in 5 min (leaf ib-leaf-02 port 11)', 'slurm-482913', 'ib-leaf-02', '2026-12-22T20:36:00Z', true),
  ('evt-0013', 'aurora-hpc', 'gpu-12', null, 'ib_link_down', null, 'critical', 'ib0 link down for 42 s (leaf ib-leaf-02 port 12)', 'slurm-482913', 'ib-leaf-02', '2026-12-22T20:38:00Z', true),
  ('evt-0014', 'aurora-hpc', 'gpu-11', null, 'ib_flap', null, 'warning', 'ib0 port flapped again; symbol error counter rising', 'slurm-482913', 'ib-leaf-02', '2026-12-22T20:47:00Z', true),
  ('evt-0015', 'aurora-hpc', 'gpu-12', null, 'ib_flap', null, 'warning', 'ib0 port flapped 3 times (leaf ib-leaf-02 port 12)', 'slurm-482913', 'ib-leaf-02', '2026-12-22T20:49:00Z', true),
  ('evt-0016', 'aurora-hpc', 'gpu-19', 4, 'xid', 63, 'warning', 'XID 63: ECC page retirement / row remapping event on GPU 4', 'k8s-train-aurora-7f3c', null, '2026-12-22T16:15:00Z', true),
  ('evt-0017', 'aurora-hpc', 'gpu-19', 4, 'ecc', null, 'warning', 'Uncorrectable ECC pending remap on GPU 4; remapped rows 7/512', 'k8s-train-aurora-7f3c', null, '2026-12-22T19:02:00Z', true),
  ('evt-0018', 'aurora-hpc', 'gpu-23', 1, 'thermal', null, 'warning', 'GPU 1 temperature 87C, approaching slowdown threshold 90C', 'k8s-train-aurora-7f3c', null, '2026-12-22T21:20:00Z', true),
  ('evt-0019', 'aurora-hpc', 'gpu-23', 7, 'thermal', null, 'warning', 'GPU 7 temperature 93C, clocks throttled', 'k8s-train-aurora-7f3c', null, '2026-12-22T21:26:00Z', true),
  ('evt-0020', 'aurora-hpc', 'gpu-27', null, 'power', null, 'warning', 'Node power draw 9.8 kW, 12% above rack D baseline', 'slurm-482977', null, '2026-12-22T22:10:00Z', true),
  ('evt-0021', 'aurora-hpc', 'gpu-28', null, 'power', null, 'warning', 'Node power draw 10.1 kW, 15% above rack D baseline', 'slurm-482977', null, '2026-12-22T22:14:00Z', true),
  ('evt-0022', 'aurora-hpc', 'gpu-46', 6, 'xid', 48, 'critical', 'XID 48: double-bit ECC error on GPU 6', null, null, '2026-12-22T11:03:00Z', true),
  ('evt-0023', 'aurora-hpc', 'gpu-46', 6, 'drain', null, 'warning', 'Node drained: DBE on GPU 6; RMA scheduled', null, null, '2026-12-22T11:15:00Z', true),
  ('evt-0024', 'aurora-hpc', 'gpu-38', null, 'drain', null, 'info', 'Node drained for scheduled firmware upgrade', null, null, '2026-12-22T12:00:00Z', true),
  ('evt-0025', 'aurora-hpc', 'gpu-40', null, 'drain', null, 'info', 'Node drained for PSU RMA', null, null, '2026-12-22T08:30:00Z', true)
on conflict (id) do nothing;

insert into public.incidents (id, cluster_id, grouping_key, title, severity, status, rule, root_cause, confidence, affected_nodes, affected_gpus, blocked_jobs, gpu_hours_at_risk, explanation, acknowledged_by, acknowledged_at, resolved_at, notes, is_demo) values
  ('inc-xid79-gpu-05', 'aurora-hpc', 'xid:79:gpu-05', 'XID 79 fallen off the bus on gpu-05', 'P2', 'resolved', 'xid_pattern', 'GPU 3 hardware fault (PCIe link lost twice)', 0.9, array['gpu-05']::text[], 8, '{}'::text[], 0, 'Repeated XID 79 on the same GPU; node drained and queued for RMA.', 'M. Haddad', '2026-12-22T05:55:00Z', '2026-12-22T06:10:00Z', 'Vendor ticket opened.', true),
  ('inc-xid48-gpu-46', 'aurora-hpc', 'xid:48:gpu-46', 'XID 48 double-bit ECC on gpu-46', 'P2', 'resolved', 'xid_pattern', 'GPU 6 HBM double-bit ECC error', 0.88, array['gpu-46']::text[], 8, '{}'::text[], 0, 'DBE on GPU 6; node drained and RMA scheduled.', 'R. Okafor', '2026-12-22T11:08:00Z', '2026-12-22T11:15:00Z', 'RMA scheduled for Dec 23.', true),
  ('inc-xid79-rack-b', 'aurora-hpc', 'xid:79:rack-B', 'XID 79 pattern across gpu-11 and gpu-12', 'P1', 'acknowledged', 'xid_pattern', 'Likely ib-leaf-02 instability cascading into GPU resets', 0.74, array['gpu-11', 'gpu-12']::text[], 16, array['slurm-482913']::text[], 144, 'Three XID 79 events on two rack B nodes within 11 minutes.', 'S. Lindqvist', '2026-12-22T21:05:00Z', null, 'Asked fabric team to check ib-leaf-02 port counters.', true)
on conflict (id) do nothing;

insert into public.handoff_shifts (id, cluster_id, shift_label, outgoing_lead, incoming_lead, starts_at, ends_at, summary, notes, checklist, brief_markdown, is_demo) values
  ('shift-2026-12-21-day', 'aurora-hpc', 'Dec 21 day shift (06:00-14:00 ET)', 'R. Okafor', 'S. Lindqvist', '2026-12-21T11:00:00Z', '2026-12-21T19:00:00Z', 'llm-70b-pretrain started on gpu-01..gpu-16 (128 GPUs). No hardware faults. IB fabric clean.', 'Baseline run. Watch checkpoint throughput on scratch filesystem.', '[{"id":"fabric","label":"Reviewed InfiniBand fabric counters","done":true},{"id":"drained","label":"Confirmed drained nodes and RMA queue","done":true},{"id":"jobs","label":"Checked long-running training jobs","done":true}]'::jsonb, null, true),
  ('shift-2026-12-21-evening', 'aurora-hpc', 'Dec 21 evening shift (14:00-22:00 ET)', 'S. Lindqvist', 'M. Haddad', '2026-12-21T19:00:00Z', '2026-12-22T03:00:00Z', 'gpu-05 XID 79 on GPU 3 at 13:22 ET; node rebooted and returned to service. Corrected ECC noise on gpu-20.', 'If gpu-05 throws XID 79 again, drain and queue RMA.', '[{"id":"fabric","label":"Reviewed InfiniBand fabric counters","done":true},{"id":"drained","label":"Confirmed drained nodes and RMA queue","done":true},{"id":"jobs","label":"Checked long-running training jobs","done":true}]'::jsonb, null, true),
  ('shift-2026-12-21-night', 'aurora-hpc', 'Dec 21 night shift (22:00-06:00 ET)', 'M. Haddad', 'R. Okafor', '2026-12-22T03:00:00Z', '2026-12-22T11:00:00Z', 'gpu-05 repeated XID 79 on GPU 3 at 00:47 ET. Drained at 01:10 ET and queued for RMA.', 'Vendor ticket open for gpu-05. gpu-40 PSU RMA scheduled for morning.', '[{"id":"fabric","label":"Reviewed InfiniBand fabric counters","done":true},{"id":"drained","label":"Confirmed drained nodes and RMA queue","done":true},{"id":"jobs","label":"Checked long-running training jobs","done":true}]'::jsonb, null, true),
  ('shift-2026-12-22-day', 'aurora-hpc', 'Dec 22 day shift (06:00-14:00 ET)', 'R. Okafor', 'S. Lindqvist', '2026-12-22T11:00:00Z', '2026-12-22T19:00:00Z', 'gpu-46 DBE on GPU 6, drained, RMA scheduled. gpu-40 PSU replacement started. gpu-38 drained for firmware upgrade.', 'Three nodes out (gpu-05, gpu-40, gpu-46). Capacity for large jobs is 45 nodes.', '[{"id":"fabric","label":"Reviewed InfiniBand fabric counters","done":true},{"id":"drained","label":"Confirmed drained nodes and RMA queue","done":true},{"id":"jobs","label":"Checked long-running training jobs","done":true}]'::jsonb, null, true),
  ('shift-2026-12-22-evening', 'aurora-hpc', 'Dec 22 evening shift (14:00-22:00 ET, outgoing)', 'S. Lindqvist', 'M. Haddad', '2026-12-22T19:00:00Z', '2026-12-23T03:00:00Z', 'Outgoing shift in progress. XID 79 cluster on gpu-11/gpu-12 with ib-leaf-02 flaps since 15:36 ET.', '', '[{"id":"fabric","label":"Reviewed InfiniBand fabric counters","done":false},{"id":"drained","label":"Confirmed drained nodes and RMA queue","done":false},{"id":"jobs","label":"Checked long-running training jobs","done":false}]'::jsonb, null, true)
on conflict (id) do nothing;

insert into public.diagnostic_uploads (id, cluster_id, node_id, incident_id, filename, content_type, size_bytes, content, uploaded_by_name, is_demo) values
  ('diag-gpu-05-nvidia-bug-report', 'aurora-hpc', 'gpu-05', 'inc-xid79-gpu-05', 'gpu-05-dmesg-xid79.log', 'text/plain', 172, 'NVRM: Xid (PCI:0000:5b:00): 79, pid=0, GPU has fallen off the bus.
NVRM: GPU 0000:5b:00.0: RmInitAdapter failed!
nvidia-smi: Unable to determine the device handle for GPU3
', 'M. Haddad', true),
  ('diag-ib-leaf-02-counters', 'aurora-hpc', 'gpu-12', 'inc-xid79-rack-b', 'ib-leaf-02-port-counters.txt', 'text/plain', 150, 'ib-leaf-02 port 11: link_downed=7 symbol_errors=18422
ib-leaf-02 port 12: link_downed=5 symbol_errors=15310
ib-leaf-02 port 13: link_downed=0 symbol_errors=12
', 'S. Lindqvist', true)
on conflict (id) do nothing;
