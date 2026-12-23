# Handoff Board

**Deterministic incident grouping and next-shift handoff briefs for HPC/AI GPU clusters.**

Built by **Minda Shewangizaw** for the AWS Builder Center *Amplify Your Ideas* hackathon, category `#workplace-efficiency`. MIT licensed, original work.

**Live production app:** [https://handoff-board.amplify.app](https://handoff-board.amplify.app) · [Demo Video](https://youtu.be/CxP_yxdqVTs) *(no login needed — explores the live 48-node / 384-GPU PostgreSQL backend in `us-east-2`)*

![Handoff Board Cluster Grid](docs/prod-01-cluster.png)


## The problem

The people who keep large GPU clusters running work in shifts. At every shift change, the outgoing on-call engineer has to explain the state of the cluster to the incoming one: which faults are really one incident, which nodes are drained, what is waiting for an RMA, and which training jobs are losing GPU-hours. Today that explanation is assembled by hand from `dmesg`, Slurm/Kubernetes state, InfiniBand counters and chat threads. It is slow, and it is easy to miss that three alerts on two nodes are one failing leaf switch.

**Handoff Board** turns raw cluster telemetry into a ranked incident queue and a ready-to-paste **Next-Shift Handoff Brief**:

- **Deterministic grouping.** Faults are grouped by fixed, explainable rules: InfiniBand flaps that share a leaf switch, multi-GPU XID 79 / 63 / 48 patterns (merged across nodes of the same rack), rack-level thermal and power anomalies, and NCCL allreduce hangs that share a job. The same input always produces the same incidents, in the same order.
- **Explainable root cause.** Every incident lists the signals behind its grouping and a root-cause confidence score.
- **Blast radius.** Affected nodes and GPUs, blocked or degraded Slurm/Kubernetes jobs, and estimated GPU-hours at risk.
- **SLA-aware ranking.** Severity (P1/P2/P3), time to acknowledge/resolve against SLA, and GPU-hours at risk decide the order.
- **Handoff brief.** Active P1/P2 incidents, drained nodes and the RMA queue, watch items, notes from previous shifts and a shift checklist, with one-click **Copy Markdown** and **Download JSON**.
- **Zero-login demo.** Judges can explore the seeded 48-node / 384-GPU cluster immediately, with no account and no password, and use **Simulate incident** (IB Leaf Switch Flap, XID 79 Fallen Off Bus, NCCL AllReduce Hang, Rack Thermal Spike) to watch the queue and brief regroup live.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser: React + Vite + Tailwind"]
    UI["Cluster grid · Incident queue · Shift handoff · Team & logs"]
    ENG["src/engine (pure TypeScript)<br/>grouping → blast radius → ranking → handoff brief"]
    DEMO["Bundled demo dataset<br/>48 nodes / 384 GPUs"]
    UI --> ENG
    DEMO -. "fallback when offline / unconfigured" .-> ENG
  end

  subgraph Amplify["AWS Amplify Gen 3 (us-east-2)"]
    HOST["Static hosting + CDN<br/>amplify.jsonc deploy"]
    API["Data API (PostgREST-compatible)"]
    AUTH["Email/password auth"]
    PG[("Managed PostgreSQL 17<br/>RLS: anon = demo read-only<br/>authenticated = team read/write")]
    API --> PG
    AUTH --> PG
  end

  HOST --> Browser
  UI -- "@aws-amplifygen3/backend-client-js" --> API
  UI -- "sign in / sign up" --> AUTH
```

The engine is a pure TypeScript module with no DOM, network or clock access, so the same code runs in the browser and in unit tests.

### Data model

| Table | Purpose |
|---|---|
| `clusters` | Cluster metadata and the snapshot time used as the reference clock |
| `nodes` | 48 GPU nodes: rack, IB leaf, status, per-GPU state (`gpus` jsonb), drain reason, RMA status, current job |
| `telemetry_events` | XID, ECC, thermal, power, IB flap/link-down, NCCL hang, drain and job events |
| `incidents` | Persisted workflow state (acknowledged / resolved / notes) keyed by the engine's deterministic `grouping_key` |
| `handoff_shifts` | Shift history, outgoing notes, checklist and saved brief markdown |
| `diagnostic_uploads` | Diagnostic log bundles (dmesg, nvidia-smi, IB counters) stored as text, up to 1 MiB |

### Access control

- **`anon`** (signed-out judges): `SELECT` only, and only on rows with `is_demo = true`. No insert, update or delete grants.
- **`authenticated`** (team members): read everything; update node status; insert telemetry; insert/update incidents; insert/update shift handoffs; insert diagnostic uploads as themselves (`uploaded_by = auth.uid()`). Column-level grants keep ids, `is_demo` and ownership columns out of reach, and nothing is deletable through the Data API, so a signed-in visitor cannot wipe the shared demo.

Every table has `enable row level security`, grants and one policy per operation, written in the migration.

> **Storage note.** Amplify Gen 3 has no managed file-storage or bucket commands; file storage is an `s3` integration for an existing bucket, and integration variables are server-side only. Because this is a static single-page app, diagnostic logs are stored in `diagnostic_uploads` behind the same grants and RLS as the rest of the data.

## Run locally

Requires Node.js 22.12 or later.

```bash
npm install
npm run dev        # http://localhost:5173, interactive demo mode
npm run test       # engine unit tests (vitest)
npm run build      # type-check + production build into dist/
npm run check:config   # validate amplify.jsonc, migration names and seed idempotency
```

With no backend configured the app runs in **interactive demo mode** on the bundled dataset (`src/data/demo-dataset.json`), which is generated from the same source as `seed.sql`.

## Deploy on AWS Amplify Gen 3

Region: `us-east-2`. These commands need AWS CLI credentials for the target account.

```bash
# 1. Check credentials and that the app name is free in this region
aws amplifygen3 app list --region us-east-2
aws amplifygen3 app get --app handoff-board --region us-east-2

# 2. Build locally first (the build service runs npm ci && npm run build itself)
npm ci && npm run build

# 3. Create the app; amplify.jsonc already declares hosting + backend, so it is kept
aws amplifygen3 create --name handoff-board --region us-east-2

# 4. Deploy to preview (default). Creates the backend, applies migrations/, builds the site
aws amplifygen3 deploy --region us-east-2

# 5. Check the backend and load the demo data (deploy never runs seed.sql)
aws amplifygen3 app get --app handoff-board --region us-east-2 --output json
aws amplifygen3 backend seed --env preview --region us-east-2

# 6. Verify anonymous read access through the Data API
aws amplifygen3 backend info -e preview --region us-east-2
```

The demo rows are also inserted by the initial migration (idempotently), because reference data a deployed app needs belongs in a migration. `seed.sql` repeats them with `ON CONFLICT DO NOTHING` for re-seeding.

Local backend development (`aws amplifygen3 local init --type fullstack`, `local run`) needs Docker or Finch. Production deploys (`aws amplifygen3 deploy -e production --region us-east-2`) happen only after `preview` has been checked and the owner approves.

To point a local dev build at the deployed preview backend instead, copy `.env.example` to `.env.local` and set `VITE_AMPLIFY_DATA_URL` and `VITE_AMPLIFY_PUBLISHABLE_KEY` from `aws amplifygen3 backend info -e preview`.

## Cost

| Item | Plan | Monthly cost |
|---|---|---|
| Amplify Gen 3 hosting (static site, CDN) | Basic (free) | $0 |
| Amplify Gen 3 backend (Postgres, Data API, auth) | Basic (free): 100 BCU-hours per backend, up to 1 GB-month storage per branch | $0 |
| Builds | Basic: 5 vCPU-hours / 400 GB-hours included | $0 |

The Basic plan is **USD $0 per month**. This app is a static bundle plus a small database (well under 1 MB of demo data), so it stays inside the Basic allowances. On Basic, a backend pauses after 7 days of inactivity and can be resumed with `aws amplifygen3 backend resume`. CloudWatch log delivery is billed separately by CloudWatch, whose free tier includes 5 GB per month.

## Proof of AWS Agent Toolkit `aws-amplify` skill usage

The `aws-amplify` skill (v3) was installed with the AWS Agent Toolkit and used to design and build this app:

```
$ aws agent-toolkit add-skill --skill-name aws-amplify --region us-east-1 --no-sign-request
  Installed aws-amplify (v3) to Cursor — ~/.cursor/skills.
```

Saved outputs — including `production-deploy-proof.txt` and `amplify-deploy-proof.txt` — are in [`docs/agent-toolkit-proof/`](docs/agent-toolkit-proof/). The skill and its Gen 3 references (`getting-started`, `core-app`, `core-routes`, `backend-start`, `backend-deploy`, `backend-migrations-create`, `backend-migrations-seed-types`, `backend-auth-grants-rls`, `backend-auth-policies`, `backend-auth-config`, `backend-sdk-client`, `backend-page-with-login`, `backend-available`) determined:

- `amplify.jsonc` shape: `deploy` (Vite → `dist`), `spa_fallback`, and `backend` with only `auth`, `database` and `migrationsDir`; `backend.auth` keeps `emailAndPassword.enabled`.
- Migration naming `migrations/<14-digit UTC>_<description>.sql`, tables in `public`, explicit RLS, grants, and `(select auth.uid())` in policies.
- Idempotent `seed.sql`, and putting reference data in the migration because `deploy` never runs `seed.sql`.
- Browser config: inlining `AMPLIFY_BACKEND_URL` and `AMPLIFY_BACKEND_PUBLISHABLE_KEY` through Vite `define`, and the `@aws-amplifygen3/backend-client-js` SDK for data and auth.
- Storage: Gen 3 has no bucket storage commands, so diagnostic logs live in Postgres.

## Project layout

```
amplify.jsonc                 Amplify Gen 3 hosting + backend config
migrations/                   Initial schema, grants and RLS policies (+ demo reference data)
seed.sql                      Idempotent demo seed (48 nodes / 384 GPUs)
scripts/generate-dataset.mjs  Generates seed.sql and src/data/demo-dataset.json
scripts/check-amplify-config.mjs
src/engine/                   Deterministic grouping, blast radius, ranking, handoff brief, simulation
src/components/               Cluster grid, incident queue, handoff panel, team & logs
src/lib/                      Backend client wrapper and demo dataset loader
tests/engine.test.ts          Engine unit tests
```

## License

[MIT](LICENSE) © 2026 Minda Shewangizaw
