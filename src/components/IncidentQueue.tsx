import { useState } from 'react'
import { SCENARIOS, type Incident, type IncidentStatus, type ScenarioId } from '../engine'
import { Button, Confidence, Panel, SeverityBadge, SlaBadge, StatusBadge, fmtTime } from './ui'

export function IncidentQueue({
  incidents,
  onStatus,
  onSimulate,
  onResetSimulations,
  simulationCount,
  canPersist,
  onSelectNode,
}: {
  incidents: Incident[]
  onStatus: (incident: Incident, status: IncidentStatus) => void
  onSimulate: (id: ScenarioId) => void
  onResetSimulations: () => void
  simulationCount: number
  canPersist: boolean
  onSelectNode?: (id: string) => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [showResolved, setShowResolved] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(incidents[0]?.key ?? null)
  const visible = incidents.filter((i) => showResolved || i.status !== 'resolved')

  return (
    <Panel
      title={`Incident queue · ${incidents.filter((i) => i.status !== 'resolved').length} active`}
      actions={
        <>
          <label className="flex items-center gap-1.5 text-xs text-slate-400">
            <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> Show resolved
          </label>
          {simulationCount > 0 && (
            <Button onClick={onResetSimulations} variant="ghost">
              Reset simulations ({simulationCount})
            </Button>
          )}
          <div className="relative">
            <Button variant="primary" onClick={() => setMenuOpen((o) => !o)} title="Inject a realistic fault scenario">
              Simulate incident ▾
            </Button>
            {menuOpen && (
              <div className="absolute right-0 z-30 mt-1 w-72 rounded-lg border border-ink-600 bg-ink-850 p-1 shadow-xl" role="menu">
                {SCENARIOS.map((s) => (
                  <button
                    key={s.id}
                    role="menuitem"
                    className="block w-full rounded-md px-3 py-2 text-left hover:bg-ink-700"
                    onClick={() => {
                      onSimulate(s.id)
                      setMenuOpen(false)
                    }}
                  >
                    <div className="text-xs font-semibold text-slate-100">{s.label}</div>
                    <div className="text-[11px] text-slate-400">{s.description}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </>
      }
    >
      <p className="mb-3 text-xs text-slate-400">
        Faults are grouped deterministically by shared InfiniBand leaf, XID signature, rack thermal/power domain or NCCL job, then ranked by severity, SLA pressure and GPU-hours at risk.
        {!canPersist && ' Changes made while signed out stay in this browser session.'}
      </p>
      <ol className="space-y-2">
        {visible.map((i) => {
          const open = expanded === i.key
          return (
            <li key={i.key} className={`rounded-lg border ${i.status === 'resolved' ? 'border-ink-700 opacity-70' : i.severity === 'P1' ? 'border-rose-500/30' : 'border-ink-700'} bg-ink-850`}>
              <button className="flex w-full flex-wrap items-center gap-2 px-3 py-2.5 text-left" onClick={() => setExpanded(open ? null : i.key)} aria-expanded={open}>
                <span className="w-6 font-mono text-xs text-slate-500">#{i.rank}</span>
                <SeverityBadge severity={i.severity} />
                <StatusBadge status={i.status} />
                <span className="text-sm font-medium text-slate-100">{i.title}</span>
                <span className="ml-auto flex items-center gap-3">
                  {i.status !== 'resolved' && <SlaBadge state={i.sla_state} />}
                  <Confidence value={i.confidence} />
                  <span className="text-slate-500">{open ? '▴' : '▾'}</span>
                </span>
              </button>
              {open && (
                <div className="border-t border-ink-700 px-3 py-3 text-xs">
                  <div className="grid gap-3 md:grid-cols-3">
                    <div>
                      <div className="text-[11px] uppercase tracking-wider text-slate-500">Blast radius</div>
                      <dl className="mt-1 space-y-0.5 text-slate-300">
                        <div>
                          Nodes:{' '}
                          {i.blast_radius.affected_nodes.map((n) => (
                            <button key={n} className="mr-1 font-mono text-sky-300 hover:underline" onClick={() => onSelectNode?.(n)}>
                              {n}
                            </button>
                          ))}
                        </div>
                        <div>GPUs affected: <span className="font-mono">{i.blast_radius.affected_gpus}</span></div>
                        <div>
                          Blocked jobs:{' '}
                          <span className="font-mono">{i.blast_radius.blocked_jobs.map((j) => `${j.job_id}${j.scheduler ? ` (${j.scheduler === 'slurm' ? 'Slurm' : 'K8s'})` : ''}`).join(', ') || 'none'}</span>
                        </div>
                        <div>GPU-hours at risk: <span className="font-mono">~{i.blast_radius.gpu_hours_at_risk}</span></div>
                      </dl>
                    </div>
                    <div>
                      <div className="text-[11px] uppercase tracking-wider text-slate-500">Root-cause signals</div>
                      <div className="mt-1 text-slate-200">{i.root_cause}</div>
                      <ul className="mt-1 space-y-0.5 text-slate-400">
                        {i.confidence_signals.map((s) => (
                          <li key={s.label}>+{Math.round(s.weight * 100)} · {s.label}</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <div className="text-[11px] uppercase tracking-wider text-slate-500">Timing</div>
                      <dl className="mt-1 space-y-0.5 text-slate-300">
                        <div>First seen: <span className="font-mono">{fmtTime(i.first_seen)}</span></div>
                        <div>Last seen: <span className="font-mono">{fmtTime(i.last_seen)}</span></div>
                        <div>Ack SLA: <span className="font-mono">{i.sla_ack_minutes} min</span> · Resolve SLA: <span className="font-mono">{i.sla_resolve_hours} h</span></div>
                        <div>Grouping key: <span className="font-mono text-slate-400">{i.key}</span></div>
                        {i.acknowledged_by && <div>Acknowledged by {i.acknowledged_by}</div>}
                      </dl>
                    </div>
                  </div>
                  <div className="mt-3">
                    <div className="text-[11px] uppercase tracking-wider text-slate-500">Why these events were grouped ({i.rule.replace(/_/g, ' ')})</div>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-300">
                      {i.explanation.map((e) => (
                        <li key={e}>{e}</li>
                      ))}
                    </ul>
                    {i.notes && <div className="mt-2 rounded bg-ink-800 px-2 py-1 text-slate-300">Notes: {i.notes}</div>}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {i.status === 'open' && (
                      <Button variant="primary" onClick={() => onStatus(i, 'acknowledged')}>
                        Acknowledge
                      </Button>
                    )}
                    {i.status !== 'resolved' && (
                      <Button onClick={() => onStatus(i, 'resolved')}>Resolve</Button>
                    )}
                    {i.status !== 'open' && (
                      <Button variant="ghost" onClick={() => onStatus(i, 'open')}>
                        Reopen
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </li>
          )
        })}
        {visible.length === 0 && <li className="text-sm text-slate-500">No incidents to show.</li>}
      </ol>
    </Panel>
  )
}
