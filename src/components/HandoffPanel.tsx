import { useState } from 'react'
import { briefToJson, briefToMarkdown, type ChecklistItem, type HandoffBrief, type HandoffShift } from '../engine'
import { Button, Panel, SeverityBadge, StatusBadge } from './ui'

function download(filename: string, text: string, type: string) {
  const blob = new Blob([text], { type })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function HandoffPanel({
  brief,
  checklist,
  onToggle,
  notes,
  onNotes,
  shifts,
  canPersist,
  onSave,
  saveState,
}: {
  brief: HandoffBrief
  checklist: ChecklistItem[]
  onToggle: (id: string) => void
  notes: string
  onNotes: (v: string) => void
  shifts: HandoffShift[]
  canPersist: boolean
  onSave: () => void
  saveState: string | null
}) {
  const [copied, setCopied] = useState(false)
  const md = briefToMarkdown({ ...brief, checklist })
  const history = [...shifts].sort((a, b) => (a.starts_at < b.starts_at ? 1 : -1))

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(md)
    } catch {
      const ta = document.createElement('textarea')
      ta.value = md
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      ta.remove()
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Panel
        className="lg:col-span-2"
        title="Next-shift handoff brief · auto-compiled"
        actions={
          <>
            <Button variant="primary" onClick={copy}>{copied ? 'Copied ✓' : 'Copy Markdown'}</Button>
            <Button onClick={() => download('handoff-brief.md', md, 'text/markdown')}>Download .md</Button>
            <Button onClick={() => download('handoff-brief.json', briefToJson({ ...brief, checklist }), 'application/json')}>Download JSON</Button>
          </>
        }
      >
        <div className="mb-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          <div className="rounded-md bg-ink-850 p-2"><div className="text-slate-500">Active P1</div><div className="font-mono text-lg text-rose-300">{brief.totals.p1}</div></div>
          <div className="rounded-md bg-ink-850 p-2"><div className="text-slate-500">Active P2</div><div className="font-mono text-lg text-amber-300">{brief.totals.p2}</div></div>
          <div className="rounded-md bg-ink-850 p-2"><div className="text-slate-500">Blocked jobs</div><div className="font-mono text-lg text-slate-100">{brief.totals.blocked_jobs}</div></div>
          <div className="rounded-md bg-ink-850 p-2"><div className="text-slate-500">GPU-hours at risk</div><div className="font-mono text-lg text-slate-100">~{brief.totals.gpu_hours_at_risk}</div></div>
        </div>
        <div className="mb-3 text-xs text-slate-400">
          {brief.outgoing_shift && <>Outgoing: <span className="text-slate-200">{brief.outgoing_shift}</span>. </>}
          {brief.incoming_shift_lead && <>Incoming lead: <span className="text-slate-200">{brief.incoming_shift_lead}</span>.</>}
        </div>

        {(['P1', 'P2'] as const).map((sev) => {
          const list = sev === 'P1' ? brief.p1 : brief.p2
          return (
            <div key={sev} className="mb-3">
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wider text-slate-400">Active {sev} incidents</h3>
              {list.length === 0 && <div className="text-xs text-slate-500">None</div>}
              <ul className="space-y-1">
                {list.map((i) => (
                  <li key={i.key} className="flex flex-wrap items-center gap-2 rounded-md bg-ink-850 px-2 py-1.5 text-xs">
                    <SeverityBadge severity={i.severity} />
                    <StatusBadge status={i.status} />
                    <span className="text-slate-200">{i.title}</span>
                    <span className="ml-auto font-mono text-slate-400">
                      {i.blast_radius.affected_gpus} GPUs · {i.blast_radius.blocked_jobs.map((j) => j.job_id).join(', ') || 'no jobs'}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )
        })}

        <div className="mb-3">
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wider text-slate-400">Drained nodes & RMA queue</h3>
          <ul className="space-y-1 text-xs">
            {brief.drained_nodes.map((d) => (
              <li key={d.node_id} className="rounded-md bg-ink-850 px-2 py-1.5">
                <span className="font-mono text-slate-100">{d.node_id}</span> <span className="text-slate-500">({d.status}, {d.rack})</span>{' '}
                <span className="text-slate-300">{d.reason}</span>
                {d.rma_status !== 'none' && <span className="ml-2 rounded bg-violet-500/15 px-1.5 text-[11px] text-violet-200">RMA {d.rma_status.replace('_', ' ')}</span>}
              </li>
            ))}
          </ul>
        </div>

        <div className="mb-3">
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wider text-slate-400">Watch items</h3>
          <ul className="space-y-1 text-xs text-slate-300">
            {brief.watch_items.map((w) => (
              <li key={w.key} className="rounded-md bg-ink-850 px-2 py-1.5">
                <span className="text-slate-100">{w.title}</span> <span className="text-slate-500">· {w.detail}</span>
              </li>
            ))}
            {brief.watch_items.length === 0 && <li className="text-slate-500">None</li>}
          </ul>
        </div>

        <details className="rounded-md border border-ink-700 bg-ink-950/60">
          <summary className="cursor-pointer px-3 py-2 text-xs text-slate-300">Markdown preview</summary>
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap px-3 pb-3 font-mono text-[11px] text-slate-300">{md}</pre>
        </details>
      </Panel>

      <div className="space-y-4">
        <Panel title="Shift checklist">
          <ul className="space-y-2 text-sm">
            {checklist.map((c) => (
              <li key={c.id}>
                <label className="flex cursor-pointer items-start gap-2">
                  <input type="checkbox" className="mt-0.5" checked={c.done} onChange={() => onToggle(c.id)} />
                  <span className={c.done ? 'text-slate-500 line-through' : 'text-slate-200'}>{c.label}</span>
                </label>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel title="Outgoing shift notes">
          <textarea
            value={notes}
            onChange={(e) => onNotes(e.target.value)}
            rows={5}
            placeholder="Anything the incoming shift must know that the telemetry doesn't show…"
            className="w-full rounded-md border border-ink-600 bg-ink-850 p-2 text-xs text-slate-200 placeholder:text-slate-600"
          />
          <div className="mt-2 flex items-center gap-2">
            <Button variant="primary" onClick={onSave}>{canPersist ? 'Save to team board' : 'Save locally'}</Button>
            {saveState && <span className="text-[11px] text-slate-400">{saveState}</span>}
          </div>
          {!canPersist && <p className="mt-2 text-[11px] text-slate-500">Sign in on the Team tab to save notes for everyone.</p>}
        </Panel>

        <Panel title="Shift history">
          <ul className="space-y-2 text-xs">
            {history.map((s) => (
              <li key={s.id} className="rounded-md bg-ink-850 px-2 py-1.5">
                <div className="font-medium text-slate-200">{s.shift_label}</div>
                <div className="text-slate-500">{s.outgoing_lead} → {s.incoming_lead}</div>
                {s.summary && <div className="mt-0.5 text-slate-300">{s.summary}</div>}
                {s.notes && <div className="mt-0.5 text-slate-400">Notes: {s.notes}</div>}
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  )
}
