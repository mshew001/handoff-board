import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  DEFAULT_CHECKLIST,
  analyzeCluster,
  applyNodeUpdates,
  briefToMarkdown,
  simulateIncident,
  type ChecklistItem,
  type ClusterDataset,
  type Incident,
  type IncidentRecord,
  type IncidentStatus,
  type ScenarioId,
  type SimulationResult,
  type TelemetryEvent,
} from './engine'
import { demoDataset } from './lib/demo'
import {
  backendConfig,
  currentUser,
  getBackend,
  loadFromBackend,
  saveIncidentState,
  saveShiftNotes,
  signIn,
  signOut,
  signUp,
  uploadDiagnostic,
  type SessionUser,
} from './lib/backend'
import { ClusterGrid } from './components/ClusterGrid'
import { IncidentQueue } from './components/IncidentQueue'
import { HandoffPanel } from './components/HandoffPanel'
import { TeamPanel } from './components/TeamPanel'
import { Stat } from './components/ui'

type Tab = 'cluster' | 'incidents' | 'handoff' | 'team'
type Source = 'loading' | 'live' | 'demo'

interface LocalOverride {
  status: IncidentStatus
  acknowledged_by: string | null
  acknowledged_at: string | null
  resolved_at: string | null
}

const TABS: { id: Tab; label: string }[] = [
  { id: 'cluster', label: 'Cluster grid' },
  { id: 'incidents', label: 'Incident queue' },
  { id: 'handoff', label: 'Shift handoff' },
  { id: 'team', label: 'Team & logs' },
]

export default function App() {
  const configured = backendConfig() !== null
  const [source, setSource] = useState<Source>('loading')
  const [sourceNote, setSourceNote] = useState<string>('')
  const [base, setBase] = useState<ClusterDataset>(() => demoDataset())
  const [user, setUser] = useState<SessionUser | null>(null)
  const [tab, setTab] = useState<Tab>('cluster')

  const [sims, setSims] = useState<{ scenario: ScenarioId; result: SimulationResult }[]>([])
  const [runs, setRuns] = useState<Record<string, number>>({})
  const [overrides, setOverrides] = useState<Record<string, LocalOverride>>({})
  const [checklist, setChecklist] = useState<ChecklistItem[]>(() => DEFAULT_CHECKLIST.map((c) => ({ ...c })))
  const [notes, setNotes] = useState('')
  const [saveState, setSaveState] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    const backend = getBackend()
    if (!backend) {
      setBase(demoDataset())
      setSource('demo')
      setSourceNote('Interactive demo · bundled 48-node / 384-GPU dataset')
      return
    }
    try {
      const ds = await loadFromBackend(backend)
      setBase(ds)
      setSource('live')
      setSourceNote('Live · AWS Amplify Gen 3 Data API')
      setUser(await currentUser(backend))
    } catch (e) {
      setBase(demoDataset())
      setSource('demo')
      setSourceNote(`Demo fallback · ${e instanceof Error ? e.message : 'backend unavailable'}`)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Apply simulated incidents on top of the loaded dataset.
  const dataset = useMemo<ClusterDataset>(() => {
    let nodes = base.nodes
    let events: TelemetryEvent[] = base.telemetry_events
    for (const s of sims) {
      nodes = applyNodeUpdates(nodes, s.result.node_updates)
      events = [...events, ...s.result.events]
    }
    const records: IncidentRecord[] = base.incidents.map((r) => {
      const o = overrides[r.grouping_key]
      return o ? { ...r, ...o } : r
    })
    for (const [key, o] of Object.entries(overrides)) {
      if (!records.some((r) => r.grouping_key === key)) {
        records.push({
          id: `local-${key}`,
          cluster_id: base.clusters[0]?.id ?? 'aurora-hpc',
          grouping_key: key,
          title: key,
          severity: 'P3',
          status: o.status,
          rule: null,
          root_cause: null,
          confidence: null,
          affected_nodes: [],
          affected_gpus: 0,
          blocked_jobs: [],
          gpu_hours_at_risk: 0,
          explanation: null,
          acknowledged_by: o.acknowledged_by,
          acknowledged_at: o.acknowledged_at,
          resolved_at: o.resolved_at,
          notes: null,
        })
      }
    }
    return { ...base, nodes, telemetry_events: events, incidents: records }
  }, [base, sims, overrides])

  const { incidents, brief } = useMemo(() => analyzeCluster(dataset, undefined, checklist), [dataset, checklist])
  const cluster = dataset.clusters[0]
  const canPersist = source === 'live' && !!user

  const flash = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(null), 3500)
  }

  const onSimulate = (id: ScenarioId) => {
    const run = (runs[id] ?? 0) + 1
    setRuns((r) => ({ ...r, [id]: run }))
    const result = simulateIncident(id, dataset.nodes, cluster.snapshot_at, run)
    setSims((s) => [...s, { scenario: id, result }])
    setTab('incidents')
    flash('Simulated incident injected: queue and handoff brief regrouped.')
  }

  const onStatus = async (incident: Incident, status: IncidentStatus) => {
    const who = user?.name || user?.email || 'demo visitor'
    const nowIso = new Date().toISOString()
    const o: LocalOverride = {
      status,
      acknowledged_by: status === 'acknowledged' ? who : status === 'open' ? null : incident.acknowledged_by,
      acknowledged_at: status === 'acknowledged' ? nowIso : status === 'open' ? null : null,
      resolved_at: status === 'resolved' ? nowIso : null,
    }
    setOverrides((prev) => ({ ...prev, [incident.key]: o }))
    const backend = getBackend()
    if (canPersist && backend) {
      const err = await saveIncidentState(backend, {
        cluster_id: cluster.id,
        grouping_key: incident.key,
        title: incident.title,
        severity: incident.severity,
        status,
        rule: incident.rule,
        root_cause: incident.root_cause,
        confidence: incident.confidence,
        affected_nodes: incident.blast_radius.affected_nodes,
        affected_gpus: incident.blast_radius.affected_gpus,
        blocked_jobs: incident.blast_radius.blocked_jobs.map((j) => j.job_id),
        gpu_hours_at_risk: incident.blast_radius.gpu_hours_at_risk,
        explanation: incident.explanation.join(' '),
        acknowledged_by: o.acknowledged_by,
        acknowledged_at: o.acknowledged_at,
        resolved_at: o.resolved_at,
        notes: incident.notes,
      })
      flash(err ? `Saved locally; backend refused: ${err}` : `Incident ${status} on the team board.`)
    } else {
      flash(`Incident ${status} (demo session only).`)
    }
  }

  const onSaveNotes = async () => {
    const backend = getBackend()
    const current = [...dataset.handoff_shifts].sort((a, b) => (a.starts_at < b.starts_at ? 1 : -1))[0]
    if (canPersist && backend && current) {
      const err = await saveShiftNotes(backend, {
        id: current.id,
        cluster_id: cluster.id,
        shift_label: current.shift_label,
        starts_at: current.starts_at,
        notes,
        checklist,
        brief_markdown: briefToMarkdown({ ...brief, checklist }),
      })
      setSaveState(err ? `Not saved: ${err}` : 'Saved to team board')
      if (!err) void refresh()
    } else {
      setSaveState('Saved locally for this demo session')
    }
  }

  const active = incidents.filter((i) => i.status !== 'resolved')

  return (
    <div className="min-h-screen">
      <header className="border-b border-ink-700 bg-ink-900/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <img src="/favicon.svg" alt="" className="h-8 w-8 rounded-lg" />
            <div>
              <h1 className="text-base font-semibold text-slate-100">Handoff Board</h1>
              <div className="text-[11px] text-slate-400">{cluster?.name ?? 'Aurora HPC/AI Cluster'} · Slurm + Kubernetes · InfiniBand NDR</div>
            </div>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2 text-[11px]">
            <span
              className={`rounded-full px-2.5 py-1 font-medium ${source === 'live' ? 'bg-emerald-500/15 text-emerald-200' : 'bg-amber-500/15 text-amber-200'}`}
              title={sourceNote}
            >
              {source === 'loading' ? 'Loading…' : source === 'live' ? '● Live data' : '● Demo mode'}
            </span>
            <span className="rounded-full bg-sky-500/10 px-2.5 py-1 text-sky-200">{user ? `Team: ${user.name || user.email}` : 'No login needed'}</span>
          </div>
        </div>
        <nav className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-4" aria-label="Sections">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm transition ${tab === t.id ? 'border-sky-400 text-slate-100' : 'border-transparent text-slate-400 hover:text-slate-200'}`}
              aria-current={tab === t.id ? 'page' : undefined}
            >
              {t.label}
              {t.id === 'incidents' && active.length > 0 && <span className="ml-1.5 rounded bg-rose-500/20 px-1.5 font-mono text-[11px] text-rose-200">{active.length}</span>}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-7xl space-y-4 px-4 py-4">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <Stat label="Nodes" value={brief.fleet.nodes_total} hint={`${brief.fleet.nodes_healthy} healthy`} />
          <Stat label="GPUs" value={brief.fleet.gpus_total} hint={`${brief.fleet.gpus_unavailable} unavailable`} />
          <Stat label="Active P1" value={brief.totals.p1} tone={brief.totals.p1 ? 'bad' : 'good'} />
          <Stat label="Active P2" value={brief.totals.p2} tone={brief.totals.p2 ? 'warn' : 'good'} />
          <Stat label="Drained / maint." value={brief.fleet.nodes_unavailable} hint={`${brief.rma_queue.length} in RMA`} />
          <Stat label="GPU-hours at risk" value={`~${brief.totals.gpu_hours_at_risk}`} hint={`${brief.totals.blocked_jobs} jobs affected`} />
        </div>

        {source === 'demo' && (
          <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-100/90">
            <strong>Judge demo mode.</strong> {sourceNote}. Explore freely without signing in, and use <em>Simulate incident</em> in the Incident queue to watch faults regroup and the handoff brief update.
          </div>
        )}

        {tab === 'cluster' && <ClusterGrid nodes={dataset.nodes} incidents={incidents} events={dataset.telemetry_events} />}
        {tab === 'incidents' && (
          <IncidentQueue
            incidents={incidents}
            onStatus={onStatus}
            onSimulate={onSimulate}
            onResetSimulations={() => {
              setSims([])
              flash('Simulations cleared.')
            }}
            simulationCount={sims.length}
            canPersist={canPersist}
            onSelectNode={() => setTab('cluster')}
          />
        )}
        {tab === 'handoff' && (
          <HandoffPanel
            brief={brief}
            checklist={checklist}
            onToggle={(id) => setChecklist((c) => c.map((x) => (x.id === id ? { ...x, done: !x.done } : x)))}
            notes={notes}
            onNotes={setNotes}
            shifts={dataset.handoff_shifts}
            canPersist={canPersist}
            onSave={onSaveNotes}
            saveState={saveState}
          />
        )}
        {tab === 'team' && (
          <TeamPanel
            backendConfigured={configured && source === 'live'}
            user={user}
            sourceLabel={sourceNote}
            onSignIn={async (e, p) => {
              const b = getBackend()
              if (!b) return 'No backend configured.'
              const err = await signIn(b, e, p)
              if (!err) {
                setUser(await currentUser(b))
                void refresh()
              }
              return err
            }}
            onSignUp={async (e, p, n) => {
              const b = getBackend()
              if (!b) return 'No backend configured.'
              const err = await signUp(b, e, p, n)
              if (!err) {
                setUser(await currentUser(b))
                void refresh()
              }
              return err
            }}
            onSignOut={async () => {
              const b = getBackend()
              if (b) await signOut(b)
              setUser(null)
              void refresh()
            }}
            uploads={dataset.diagnostic_uploads}
            nodes={dataset.nodes}
            incidents={incidents}
            onUpload={async (u) => {
              const b = getBackend()
              if (!b) return 'No backend configured.'
              const rec = u.incident_key ? incidents.find((i) => i.key === u.incident_key)?.record_id ?? null : null
              const err = await uploadDiagnostic(b, {
                cluster_id: cluster.id,
                node_id: u.node_id,
                incident_id: rec,
                filename: u.filename,
                content_type: u.content_type,
                size_bytes: u.size_bytes,
                content: u.content,
                uploaded_by_name: user?.name || user?.email || null,
              })
              if (!err) void refresh()
              return err
            }}
          />
        )}
      </main>

      <footer className="mx-auto max-w-7xl px-4 pb-6 pt-2 text-[11px] text-slate-500">
        Handoff Board · MIT License · Built by Minda Shewangizaw on AWS Amplify Gen 3 (Postgres, Data API with row level security, email/password auth).
      </footer>

      {toast && (
        <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-lg border border-ink-600 bg-ink-800 px-4 py-2 text-xs text-slate-100 shadow-xl" role="status">
          {toast}
        </div>
      )}
    </div>
  )
}
