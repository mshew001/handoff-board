# Handoff Board: Deterministic GPU Cluster Triage and Shift Handoffs on AWS Amplify Gen 3

#workplace-efficiency

**Live Production App (no login needed):** [https://handoff-board.amplify.app](https://handoff-board.amplify.app)  
**Public Source Code (MIT):** [https://github.com/mshew001/handoff-board](https://github.com/mshew001/handoff-board)  
**Demo Video:** https://youtu.be/CxP_yxdqVTs

## The Operational Problem

Anyone who has operated a multi-rack HPC or AI GPU cluster knows that the hardest fifteen minutes of an on-call shift happen right at shift change. Outgoing engineers have to synthesize raw `dmesg` XID errors, Slurm and Kubernetes node drain states, InfiniBand symbol-error and port-flap counters, pending hardware RMAs, and scattered chat threads into a coherent picture for the incoming shift.

When that handoff is assembled manually, two failure modes show up immediately. First, correlated faults get triaged as separate tickets — for example, five InfiniBand port flaps and a stalled Slurm training job across two nodes on the same rack are really one failing leaf switch, not independent GPU failures. Second, critical context about drained nodes, RMA progress, and GPU-hours at risk gets buried in scrollback, costing both engineering time and expensive accelerator capacity.

I built **Handoff Board** to eliminate that manual scramble. It ingests cluster node state and fault telemetry, groups related signals deterministically into a ranked incident queue, and compiles a ready-to-paste **Next-Shift Handoff Brief** in Markdown or JSON.

![Handoff Board Cluster Grid](docs/prod-01-cluster.png)

## Deterministic Grouping Over Black-Box Guesswork

In production infrastructure, on-call engineers need to trust *why* alerts were merged. Instead of opaque scoring, Handoff Board's triage engine (`src/engine/`) is a pure TypeScript module with zero DOM, network, or clock dependencies, verified by 34 Vitest unit tests. Given the same telemetry snapshot, it always produces the exact same incident groupings, blast radius, and priority order:

- **InfiniBand leaf switch correlation:** Port flaps and link-down events on nodes sharing an InfiniBand leaf switch (`ib-leaf-02`) are grouped with downstream job failures, explicitly warning operators to check the fabric before pulling GPUs.
- **Rack-scoped XID signatures:** Multi-GPU XID 79 (fallen off the bus), XID 63 (ECC page retirement), and XID 48 patterns are grouped across nodes in the same rack.
- **Rack thermal and power domains:** Cooling and power anomalies are correlated by rack domain.
- **NCCL collective stragglers:** Multi-node NCCL AllReduce hangs sharing a Slurm or Kubernetes job ID are merged into one incident with affected GPU counts and GPU-hours at risk.

Every incident card displays its explicit root-cause signals, confidence breakdown, SLA timers, and blast radius. Judges can explore the live 48-node / 384-GPU H100 cluster immediately without logging in, inspect per-GPU telemetry in the node drawer, and click **Simulate incident** to watch an injected NCCL hang or thermal spike regroup the queue in real time.

![Handoff Board Incident Queue](docs/prod-02-incidents.png)

## Architecture and Security on AWS Amplify Gen 3

Handoff Board is deployed in `us-east-2` on **AWS Amplify Gen 3**, configured declaratively through `amplify.jsonc`:

- **Frontend Hosting & CDN:** React 19, Vite, and Tailwind CSS built and served from `https://handoff-board.amplify.app`.
- **Managed PostgreSQL 17 & Data API:** Six tables (`clusters`, `nodes`, `telemetry_events`, `incidents`, `handoff_shifts`, and `diagnostic_uploads`) migrated cleanly via `migrations/20261223025251_initial_schema.sql`, with an idempotent `seed.sql` fallback. Diagnostic bundles (`dmesg`, `nvidia-smi`, InfiniBand counters) live directly in `diagnostic_uploads` behind the same database permissions.
- **Row-Level Security (RLS) & Auth:** Every table enforces PostgreSQL RLS with explicit per-operation policies. Signed-out visitors (`anon`) have `SELECT`-only access to `is_demo = true` rows; unauthenticated `POST`, `PATCH`, and `DELETE` requests are rejected with **HTTP 401** (`42501 permission denied`). Signed-in engineers (`authenticated` via Amplify Gen 3 email/password auth) can update node state, acknowledge incidents, record shift handoffs, and upload diagnostic logs as themselves (`uploaded_by = auth.uid()`), while destructive deletes remain blocked through the Data API.

![Handoff Board Shift Handoff Brief](docs/prod-03-handoff.png)

## Built with the AWS Agent Toolkit `aws-amplify` Skill

I installed and used the official **AWS Agent Toolkit `aws-amplify` (v3)** skill (`aws agent-toolkit add-skill --skill-name aws-amplify --region us-east-1 --no-sign-request`) throughout design and deployment. Its Gen 3 reference guides directly shaped the `amplify.jsonc` schema, UTC-timestamped migration layout, explicit `(select auth.uid())` RLS policies, Vite `define` injection for `AMPLIFY_BACKEND_URL`, and `@aws-amplifygen3/backend-client-js` client wiring. Redacted CLI transcripts and live production verification logs are archived in `docs/agent-toolkit-proof/`.

## AWS Cost Breakdown

Handoff Board runs completely within the **AWS Amplify Gen 3 Basic Plan ($0/month)**:

| Service Component | Amplify Gen 3 Basic Allowance | Estimated Monthly Cost |
|---|---|---|
| Static Hosting & CDN | Included on Basic plan | **$0.00** |
| Managed PostgreSQL 17 + Data API + Auth | 100 BCU-hours/month, up to 1 GB storage per branch (< 1 MB used) | **$0.00** |
| Managed Builds | 5 vCPU-hours / 400 GB-hours included | **$0.00** |
| CloudWatch Logs | AWS Free Tier (5 GB/month) | **$0.00** |

*Operational note:* On the Basic plan, an idle PostgreSQL backend automatically pauses after 7 days of inactivity and can be resumed on demand via `aws amplifygen3 backend resume`. Keeping a lightweight weekly health check against `/health` keeps the live demo warm for reviewers at zero cost.

Try the live cluster at [https://handoff-board.amplify.app](https://handoff-board.amplify.app) or inspect the full MIT-licensed repository at [https://github.com/mshew001/handoff-board](https://github.com/mshew001/handoff-board).
