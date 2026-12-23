import { useMemo, useState } from 'react'
import type { ClusterNode, Incident, NodeStatus } from '../engine'
import { GPU_COLORS, NodeStatusBadge, Panel, fmtTime } from './ui'

const STATUSES: NodeStatus[] = ['healthy', 'warning', 'critical', 'drained', 'maintenance']

export function ClusterGrid({ nodes, incidents, events }: { nodes: ClusterNode[]; incidents: Incident[]; events: { node_id: string; occurred_at: string; message: string; severity: string; kind: string; id: string }[] }) {
  const [status, setStatus] = useState<string>('all')
  const [leaf, setLeaf] = useState<string>('all')
  const [rack, setRack] = useState<string>('all')
  const [selected, setSelected] = useState<string | null>(null)

  const leaves = useMemo(() => [...new Set(nodes.map((n) => n.ib_leaf))].sort(), [nodes])
  const racks = useMemo(() => [...new Set(nodes.map((n) => n.rack))].sort(), [nodes])
  const sorted = useMemo(() => [...nodes].sort((a, b) => (a.id < b.id ? -1 : 1)), [nodes])
  const matches = (n: ClusterNode) => (status === 'all' || n.status === status) && (leaf === 'all' || n.ib_leaf === leaf) && (rack === 'all' || n.rack === rack)
  const sel = selected ? nodes.find((n) => n.id === selected) ?? null : null

  const counts = STATUSES.map((s) => ({ s, n: nodes.filter((x) => x.status === s).length }))

  const selectCls = 'rounded-md border border-ink-600 bg-ink-800 px-2 py-1 text-xs text-slate-200'

  return (
    <Panel
      title={`Cluster grid · ${nodes.length} nodes × 8 GPUs`}
      actions={
        <>
          <label className="flex items-center gap-1 text-xs text-slate-400">
            Status
            <select className={selectCls} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
              <option value="all">all</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1 text-xs text-slate-400">
            IB leaf
            <select className={selectCls} value={leaf} onChange={(e) => setLeaf(e.target.value)} aria-label="Filter by InfiniBand leaf">
              <option value="all">all</option>
              {leaves.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1 text-xs text-slate-400">
            Rack
            <select className={selectCls} value={rack} onChange={(e) => setRack(e.target.value)} aria-label="Filter by rack">
              <option value="all">all</option>
              {racks.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
        </>
      }
    >
      <div className="mb-3 flex flex-wrap gap-3 text-[11px] text-slate-400">
        {counts.map(({ s, n }) => (
          <span key={s} className="flex items-center gap-1.5">
            <span className={`inline-block h-2.5 w-2.5 rounded-sm ${GPU_COLORS[s === 'drained' ? 'offline' : s === 'maintenance' ? 'offline' : s]} ${s === 'maintenance' ? '!bg-violet-500/70' : ''}`} />
            {s} <span className="font-mono text-slate-300">{n}</span>
          </span>
        ))}
        <span className="ml-auto">Each cell is one GPU. Click a node for details.</span>
      </div>
      <div className="grid grid-cols-4 gap-2 sm:grid-cols-6 lg:grid-cols-8">
        {sorted.map((n) => {
          const dim = !matches(n)
          const active = incidents.some((i) => i.status !== 'resolved' && i.blast_radius.affected_nodes.includes(n.id))
          return (
            <button
              key={n.id}
              onClick={() => setSelected(n.id)}
              aria-label={`${n.id} ${n.status}`}
              className={`rounded-lg border p-1.5 text-left transition ${selected === n.id ? 'border-sky-400' : active ? 'border-rose-500/40' : 'border-ink-700'} bg-ink-850 hover:border-sky-500/60 ${dim ? 'opacity-20' : ''}`}
            >
              <div className="mb-1 flex items-center justify-between">
                <span className="font-mono text-[11px] font-semibold text-slate-200">{n.id}</span>
                <span className={`h-1.5 w-1.5 rounded-full ${n.status === 'healthy' ? 'bg-emerald-400' : n.status === 'warning' ? 'bg-amber-400' : n.status === 'critical' ? 'bg-rose-500' : n.status === 'maintenance' ? 'bg-violet-400' : 'bg-slate-400'}`} />
              </div>
              <div className="grid grid-cols-4 gap-0.5">
                {n.gpus.map((g) => (
                  <span key={g.index} title={`GPU ${g.index}: ${g.status}, ${g.temp_c}°C, ${g.utilization_pct}%${g.xid ? `, XID ${g.xid}` : ''}`} className={`h-3 rounded-[2px] ${GPU_COLORS[g.status]}`} />
                ))}
              </div>
              <div className="mt-1 truncate font-mono text-[10px] text-slate-500">{n.ib_leaf.replace('ib-leaf-', 'leaf ')} · {n.rack}</div>
            </button>
          )
        })}
      </div>

      {sel && <NodeDrawer node={sel} incidents={incidents} events={events.filter((e) => e.node_id === sel.id)} onClose={() => setSelected(null)} />}
    </Panel>
  )
}

function NodeDrawer({ node, incidents, events, onClose }: { node: ClusterNode; incidents: Incident[]; events: { occurred_at: string; message: string; severity: string; kind: string; id: string }[]; onClose: () => void }) {
  const related = incidents.filter((i) => i.blast_radius.affected_nodes.includes(node.id))
  const sortedEvents = [...events].sort((a, b) => (a.occurred_at < b.occurred_at ? 1 : -1))
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/50" onClick={onClose} role="dialog" aria-modal="true" aria-label={`${node.id} details`}>
      <aside className="h-full w-full max-w-md overflow-y-auto border-l border-ink-700 bg-ink-900 p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <div>
            <div className="font-mono text-xl font-semibold text-slate-100">{node.hostname}</div>
            <div className="mt-1 flex items-center gap-2 text-xs text-slate-400">
              <NodeStatusBadge status={node.status} />
              <span>{node.rack}</span>·<span>{node.ib_leaf}</span>
            </div>
          </div>
          <button onClick={onClose} className="rounded-md border border-ink-600 px-2 py-1 text-xs text-slate-300 hover:bg-ink-800" aria-label="Close node details">
            Close
          </button>
        </div>

        <dl className="mt-4 grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-md bg-ink-850 p-2"><dt className="text-slate-500">GPU model</dt><dd className="text-slate-200">{node.gpu_model}</dd></div>
          <div className="rounded-md bg-ink-850 p-2"><dt className="text-slate-500">Scheduler</dt><dd className="text-slate-200">{node.scheduler === 'slurm' ? 'Slurm' : 'Kubernetes'}</dd></div>
          <div className="col-span-2 rounded-md bg-ink-850 p-2">
            <dt className="text-slate-500">Current job</dt>
            <dd className="font-mono text-slate-200">{node.job_id ? `${node.job_id} · ${node.job_name} (${node.job_user}), ~${node.job_remaining_hours} h left` : 'none'}</dd>
          </div>
          {node.drain_reason && (
            <div className="col-span-2 rounded-md bg-ink-850 p-2"><dt className="text-slate-500">Drain reason</dt><dd className="text-slate-200">{node.drain_reason}</dd></div>
          )}
          <div className="rounded-md bg-ink-850 p-2"><dt className="text-slate-500">RMA status</dt><dd className="text-slate-200">{node.rma_status.replace('_', ' ')}</dd></div>
        </dl>

        <h3 className="mt-5 text-xs font-semibold uppercase tracking-wider text-slate-400">GPUs</h3>
        <div className="mt-2 grid grid-cols-2 gap-2">
          {node.gpus.map((g) => (
            <div key={g.index} className="flex items-center gap-2 rounded-md border border-ink-700 bg-ink-850 px-2 py-1.5 text-xs">
              <span className={`h-3 w-3 rounded-sm ${GPU_COLORS[g.status]}`} />
              <span className="font-mono text-slate-200">GPU {g.index}</span>
              <span className="ml-auto font-mono text-slate-400">{g.temp_c}°C · {g.utilization_pct}%</span>
              {g.xid && <span className="rounded bg-rose-500/20 px-1 font-mono text-[10px] text-rose-300">XID {g.xid}</span>}
            </div>
          ))}
        </div>

        <h3 className="mt-5 text-xs font-semibold uppercase tracking-wider text-slate-400">Related incidents</h3>
        <ul className="mt-2 space-y-1 text-xs">
          {related.length === 0 && <li className="text-slate-500">None</li>}
          {related.map((i) => (
            <li key={i.key} className="rounded-md bg-ink-850 px-2 py-1.5">
              <span className="font-semibold text-slate-200">{i.severity}</span> {i.title} <span className="text-slate-500">({i.status})</span>
            </li>
          ))}
        </ul>

        <h3 className="mt-5 text-xs font-semibold uppercase tracking-wider text-slate-400">Recent telemetry</h3>
        <ul className="mt-2 space-y-1 text-xs">
          {sortedEvents.length === 0 && <li className="text-slate-500">No events</li>}
          {sortedEvents.map((e) => (
            <li key={e.id} className="rounded-md bg-ink-850 px-2 py-1.5">
              <div className="flex justify-between gap-2">
                <span className={e.severity === 'critical' ? 'text-rose-300' : e.severity === 'warning' ? 'text-amber-300' : 'text-slate-400'}>{e.kind}</span>
                <span className="font-mono text-[10px] text-slate-500">{fmtTime(e.occurred_at)}</span>
              </div>
              <div className="text-slate-300">{e.message}</div>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  )
}
