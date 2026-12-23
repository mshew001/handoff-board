import { useRef, useState } from 'react'
import type { ClusterNode, DiagnosticUpload, Incident } from '../engine'
import type { SessionUser } from '../lib/backend'
import { Button, Panel, fmtTime } from './ui'

const MAX_BYTES = 1024 * 1024

export function TeamPanel({
  backendConfigured,
  user,
  onSignIn,
  onSignUp,
  onSignOut,
  uploads,
  nodes,
  incidents,
  onUpload,
  sourceLabel,
}: {
  backendConfigured: boolean
  user: SessionUser | null
  onSignIn: (email: string, password: string) => Promise<string | null>
  onSignUp: (email: string, password: string, name: string) => Promise<string | null>
  onSignOut: () => Promise<void>
  uploads: DiagnosticUpload[]
  nodes: ClusterNode[]
  incidents: Incident[]
  onUpload: (u: { node_id: string | null; incident_key: string | null; filename: string; content_type: string; size_bytes: number; content: string }) => Promise<string | null>
  sourceLabel: string
}) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [authMsg, setAuthMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [nodeId, setNodeId] = useState('')
  const [incidentKey, setIncidentKey] = useState('')
  const [uploadMsg, setUploadMsg] = useState<string | null>(null)
  const [localUploads, setLocalUploads] = useState<DiagnosticUpload[]>([])
  const fileRef = useRef<HTMLInputElement>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setAuthMsg(null)
    const err = mode === 'signin' ? await onSignIn(email, password) : await onSignUp(email, password, name || email.split('@')[0])
    setBusy(false)
    setAuthMsg(err ?? null)
    if (!err) setPassword('')
  }

  const handleFile = async (file: File) => {
    setUploadMsg(null)
    if (file.size > MAX_BYTES) {
      setUploadMsg('File is larger than 1 MiB. Upload a trimmed log excerpt.')
      return
    }
    const content = await file.text()
    if (user) {
      const err = await onUpload({ node_id: nodeId || null, incident_key: incidentKey || null, filename: file.name, content_type: file.type || 'text/plain', size_bytes: file.size, content })
      setUploadMsg(err ? `Upload failed: ${err}` : `Uploaded ${file.name} to the team board.`)
    } else {
      setLocalUploads((l) => [
        { id: `local-${Date.now()}`, cluster_id: 'aurora-hpc', node_id: nodeId || null, incident_id: incidentKey || null, filename: file.name, content_type: file.type || 'text/plain', size_bytes: file.size, content, uploaded_by_name: 'demo visitor' },
        ...l,
      ])
      setUploadMsg(`Added ${file.name} to this demo session only (sign in to store it).`)
    }
    if (fileRef.current) fileRef.current.value = ''
  }

  const allUploads = [...localUploads, ...uploads]
  const inputCls = 'w-full rounded-md border border-ink-600 bg-ink-850 px-2 py-1.5 text-xs text-slate-200'

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel title="Team sign-in (optional)">
        <div className="mb-3 flex items-center gap-2 text-xs">
          {user ? (
            <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-emerald-200">Signed in as {user.name || user.email}</span>
          ) : (
            <span className="rounded bg-amber-500/15 px-2 py-0.5 text-amber-200">Demo mode · not signed in</span>
          )}
          <span className="text-slate-500">{sourceLabel}</span>
        </div>
        <p className="mb-3 text-xs text-slate-400">
          Judges never need an account: the whole board is readable signed out. Team members sign in with Amplify Gen 3 email/password auth to
          acknowledge and resolve incidents, save shift handoff notes and upload diagnostic logs. Row level security enforces this on the server.
        </p>
        {!backendConfigured && (
          <div className="mb-3 rounded-md border border-ink-700 bg-ink-850 p-2 text-xs text-slate-400">
            No Amplify backend is configured for this build, so sign-in is disabled and the app runs on the bundled demo dataset.
          </div>
        )}
        {user ? (
          <Button onClick={() => onSignOut()}>Sign out</Button>
        ) : (
          <form onSubmit={submit} className="space-y-2">
            {mode === 'signup' && (
              <input className={inputCls} placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
            )}
            <input className={inputCls} type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
            <input
              className={inputCls}
              type="password"
              placeholder={mode === 'signup' ? 'Password (10+ characters)' : 'Password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              required
            />
            <div className="flex items-center gap-2">
              <Button type="submit" variant="primary" disabled={!backendConfigured || busy}>
                {mode === 'signin' ? 'Sign in' : 'Create team account'}
              </Button>
              <Button variant="ghost" onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}>
                {mode === 'signin' ? 'Need an account?' : 'Have an account?'}
              </Button>
            </div>
            {authMsg && <div className="text-xs text-rose-300">{authMsg}</div>}
          </form>
        )}
      </Panel>

      <Panel title="Diagnostic log upload">
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="text-xs text-slate-400">
            Node
            <select className={inputCls} value={nodeId} onChange={(e) => setNodeId(e.target.value)}>
              <option value="">(none)</option>
              {[...nodes].sort((a, b) => (a.id < b.id ? -1 : 1)).map((n) => (
                <option key={n.id} value={n.id}>{n.id}</option>
              ))}
            </select>
          </label>
          <label className="text-xs text-slate-400">
            Incident
            <select className={inputCls} value={incidentKey} onChange={(e) => setIncidentKey(e.target.value)}>
              <option value="">(none)</option>
              {incidents.filter((i) => i.status !== 'resolved').map((i) => (
                <option key={i.key} value={i.key}>{i.severity} · {i.title}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="mt-3">
          <input
            ref={fileRef}
            type="file"
            accept=".log,.txt,.out,.json,text/plain"
            className="block w-full text-xs text-slate-300 file:mr-3 file:rounded-md file:border file:border-ink-600 file:bg-ink-800 file:px-2.5 file:py-1.5 file:text-xs file:text-slate-200"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void handleFile(f)
            }}
          />
          <p className="mt-1 text-[11px] text-slate-500">
            Text logs up to 1 MiB (dmesg, nvidia-smi, IB counters). Stored in the <span className="font-mono">diagnostic_uploads</span> table behind row level security:
            Amplify Gen 3 has no managed bucket storage, and a browser cannot reach the server-side S3 integration.
          </p>
          {uploadMsg && <div className="mt-1 text-xs text-sky-300">{uploadMsg}</div>}
        </div>

        <h3 className="mt-4 text-xs font-semibold uppercase tracking-wider text-slate-400">Uploaded logs</h3>
        <ul className="mt-2 space-y-1 text-xs">
          {allUploads.length === 0 && <li className="text-slate-500">No logs uploaded yet.</li>}
          {allUploads.map((u) => (
            <li key={u.id}>
              <details className="rounded-md bg-ink-850 px-2 py-1.5">
                <summary className="cursor-pointer">
                  <span className="font-mono text-slate-200">{u.filename}</span>
                  <span className="text-slate-500"> · {u.node_id ?? 'no node'} · {u.uploaded_by_name ?? 'team member'}{u.created_at ? ` · ${fmtTime(u.created_at)}` : ''}</span>
                </summary>
                <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-slate-300">{u.content}</pre>
              </details>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  )
}
