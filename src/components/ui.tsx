import type { ReactNode } from 'react'
import type { IncidentSeverity, IncidentStatus, NodeStatus, GpuState } from '../engine'

export function Panel({ title, actions, children, className = '' }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-ink-700 bg-ink-900/80 shadow-lg shadow-black/20 ${className}`}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-700 px-4 py-3">
          <h2 className="text-sm font-semibold tracking-wide text-slate-100">{title}</h2>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  )
}

export function Button({
  children,
  onClick,
  variant = 'default',
  disabled,
  type = 'button',
  title,
  className = '',
}: {
  children: ReactNode
  onClick?: () => void
  variant?: 'default' | 'primary' | 'ghost' | 'danger'
  disabled?: boolean
  type?: 'button' | 'submit'
  title?: string
  className?: string
}) {
  const styles = {
    default: 'border-ink-600 bg-ink-800 text-slate-200 hover:bg-ink-700',
    primary: 'border-sky-500/60 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25',
    ghost: 'border-transparent bg-transparent text-slate-300 hover:bg-ink-800',
    danger: 'border-rose-500/50 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20',
  }[variant]
  return (
    <button
      type={type}
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${styles} ${className}`}
    >
      {children}
    </button>
  )
}

const badge = 'inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide'

export function SeverityBadge({ severity }: { severity: IncidentSeverity }) {
  const c = severity === 'P1' ? 'bg-rose-500/20 text-rose-300 ring-1 ring-rose-500/40' : severity === 'P2' ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40' : 'bg-slate-500/20 text-slate-300 ring-1 ring-slate-500/40'
  return <span className={`${badge} ${c}`}>{severity}</span>
}

export function StatusBadge({ status }: { status: IncidentStatus }) {
  const c = status === 'open' ? 'bg-rose-500/10 text-rose-200' : status === 'acknowledged' ? 'bg-sky-500/15 text-sky-200' : 'bg-emerald-500/15 text-emerald-200'
  return <span className={`${badge} ${c}`}>{status}</span>
}

export function SlaBadge({ state }: { state: 'on_track' | 'at_risk' | 'breached' }) {
  const c = state === 'breached' ? 'text-rose-300' : state === 'at_risk' ? 'text-amber-300' : 'text-emerald-300'
  return <span className={`text-[11px] font-medium ${c}`}>SLA {state.replace('_', ' ')}</span>
}

export const NODE_COLORS: Record<NodeStatus, string> = {
  healthy: 'bg-emerald-500/70',
  warning: 'bg-amber-400/80',
  critical: 'bg-rose-500/85',
  drained: 'bg-slate-500/70',
  maintenance: 'bg-violet-500/70',
}

export const GPU_COLORS: Record<GpuState['status'], string> = {
  healthy: 'bg-emerald-500/80',
  warning: 'bg-amber-400',
  critical: 'bg-rose-500',
  failed: 'bg-rose-700',
  offline: 'bg-slate-600',
}

export function NodeStatusBadge({ status }: { status: NodeStatus }) {
  return (
    <span className={`${badge} text-ink-950 ${NODE_COLORS[status]}`}>{status}</span>
  )
}

export function Stat({ label, value, hint, tone = 'default' }: { label: string; value: ReactNode; hint?: string; tone?: 'default' | 'bad' | 'warn' | 'good' }) {
  const c = tone === 'bad' ? 'text-rose-300' : tone === 'warn' ? 'text-amber-300' : tone === 'good' ? 'text-emerald-300' : 'text-slate-100'
  return (
    <div className="rounded-lg border border-ink-700 bg-ink-850 px-3 py-2">
      <div className="text-[11px] uppercase tracking-wider text-slate-400">{label}</div>
      <div className={`mt-0.5 font-mono text-lg font-semibold ${c}`}>{value}</div>
      {hint && <div className="text-[11px] text-slate-500">{hint}</div>}
    </div>
  )
}

export function Confidence({ value }: { value: number }) {
  const pct = Math.round(value * 100)
  return (
    <div className="flex items-center gap-2" title={`Root-cause confidence ${pct}%`}>
      <div className="h-1.5 w-16 overflow-hidden rounded bg-ink-700">
        <div className="h-full rounded bg-sky-400" style={{ width: `${pct}%` }} />
      </div>
      <span className="font-mono text-[11px] text-slate-300">{pct}%</span>
    </div>
  )
}

export function fmtTime(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'America/New_York', hour12: false }) + ' ET'
}
