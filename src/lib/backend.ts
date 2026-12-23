// AWS Amplify Gen 3 backend access (Data API over PostgREST + email/password auth).
// Uses the official Gen 3 client SDK. When no backend is configured, or it cannot be
// reached, callers fall back to the bundled demo dataset.

import { createClient } from '@aws-amplifygen3/backend-client-js'
import type { ClusterDataset, DiagnosticUpload, HandoffShift, IncidentRecord } from '../engine'

type BackendClient = ReturnType<typeof createClient>

export interface BackendConfig {
  url: string
  key: string
}

export function backendConfig(): BackendConfig | null {
  const env = import.meta.env
  const url = (env.AMPLIFY_BACKEND_URL || env.VITE_AMPLIFY_DATA_URL || '').trim()
  const key = (env.AMPLIFY_BACKEND_PUBLISHABLE_KEY || env.VITE_AMPLIFY_PUBLISHABLE_KEY || '').trim()
  if (!url || !key) return null
  return { url, key }
}

let client: BackendClient | null = null
export function getBackend(): BackendClient | null {
  const cfg = backendConfig()
  if (!cfg) return null
  if (!client) client = createClient(cfg.url, cfg.key)
  return client
}

export interface SessionUser {
  id: string
  email?: string
  name?: string
}

function withTimeout<T>(p: PromiseLike<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Backend did not answer within ${ms / 1000}s`)), ms)
    Promise.resolve(p).then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        clearTimeout(t)
        reject(e)
      },
    )
  })
}

const num = (v: unknown): number => (v == null ? 0 : Number(v))

/** Reads the six tables through the Data API as the current role (anon when signed out). */
export async function loadFromBackend(backend: BackendClient): Promise<ClusterDataset> {
  const [clusters, nodes, events, incidents, shifts, uploads] = await withTimeout(
    Promise.all([
      backend.from('clusters').select('*').order('id'),
      backend.from('nodes').select('*').order('id'),
      backend.from('telemetry_events').select('*').order('occurred_at').order('id').limit(1000),
      backend.from('incidents').select('*').order('id'),
      backend.from('handoff_shifts').select('*').order('starts_at'),
      backend.from('diagnostic_uploads').select('*').order('created_at', { ascending: false }).limit(200),
    ]),
    12000,
  )
  for (const r of [clusters, nodes, events, incidents, shifts, uploads]) {
    if (r.error) throw new Error(`${r.error.code ?? ''} ${r.error.message}`.trim())
  }
  if (!clusters.data?.length || !nodes.data?.length) {
    throw new Error('Backend reachable but the demo cluster is not seeded yet')
  }
  return {
    clusters: clusters.data as ClusterDataset['clusters'],
    nodes: (nodes.data as ClusterDataset['nodes']).map((n) => ({ ...n, job_remaining_hours: n.job_remaining_hours == null ? null : Number(n.job_remaining_hours) })),
    telemetry_events: (events.data ?? []) as ClusterDataset['telemetry_events'],
    incidents: ((incidents.data ?? []) as IncidentRecord[]).map((i) => ({
      ...i,
      confidence: i.confidence == null ? null : Number(i.confidence),
      gpu_hours_at_risk: num(i.gpu_hours_at_risk),
    })),
    handoff_shifts: (shifts.data ?? []) as HandoffShift[],
    diagnostic_uploads: (uploads.data ?? []) as DiagnosticUpload[],
  }
}

export async function currentUser(backend: BackendClient): Promise<SessionUser | null> {
  try {
    const { data } = await withTimeout(backend.auth.getSession(), 8000)
    const u = data?.session?.user
    return u ? { id: u.id, email: u.email ?? undefined, name: u.name ?? undefined } : null
  } catch {
    return null
  }
}

function authError(error: { code?: string; message?: string } | null | undefined): string | null {
  if (!error) return null
  switch (error.code) {
    case 'INVALID_EMAIL_OR_PASSWORD':
      return 'Email or password is incorrect.'
    case 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL':
    case 'USER_ALREADY_EXISTS':
      return 'An account with this email already exists. Sign in instead.'
    case 'PASSWORD_TOO_SHORT':
      return 'Password is too short (minimum 10 characters).'
    default:
      return error.message || 'Sign-in failed.'
  }
}

export async function signIn(backend: BackendClient, email: string, password: string): Promise<string | null> {
  const { error } = await backend.auth.signIn.email({ email, password })
  return authError(error)
}

export async function signUp(backend: BackendClient, email: string, password: string, name: string): Promise<string | null> {
  const { error } = await backend.auth.signUp.email({ email, password, name })
  return authError(error)
}

export async function signOut(backend: BackendClient): Promise<void> {
  await backend.auth.signOut()
}

export interface IncidentWrite {
  cluster_id: string
  grouping_key: string
  title: string
  severity: string
  status: string
  rule: string
  root_cause: string
  confidence: number
  affected_nodes: string[]
  affected_gpus: number
  blocked_jobs: string[]
  gpu_hours_at_risk: number
  explanation: string
  acknowledged_by: string | null
  acknowledged_at: string | null
  resolved_at: string | null
  notes: string | null
}

export async function saveIncidentState(backend: BackendClient, row: IncidentWrite): Promise<string | null> {
  const { error } = await backend.from('incidents').upsert(row, { onConflict: 'cluster_id,grouping_key' })
  return error ? `${error.message}` : null
}

export async function saveShiftNotes(
  backend: BackendClient,
  shift: { id: string; cluster_id: string; shift_label: string; starts_at: string; notes: string; checklist: unknown; brief_markdown: string },
): Promise<string | null> {
  const { data, error } = await backend
    .from('handoff_shifts')
    .update({ notes: shift.notes, checklist: shift.checklist, brief_markdown: shift.brief_markdown, updated_at: new Date().toISOString() })
    .eq('id', shift.id)
    .select('id')
  if (error) return error.message
  if (data && data.length) return null
  const ins = await backend.from('handoff_shifts').insert(shift).select('id')
  return ins.error ? ins.error.message : null
}

export async function uploadDiagnostic(
  backend: BackendClient,
  row: { cluster_id: string; node_id: string | null; incident_id: string | null; filename: string; content_type: string; size_bytes: number; content: string; uploaded_by_name: string | null },
): Promise<string | null> {
  const { error } = await backend.from('diagnostic_uploads').insert(row)
  return error ? error.message : null
}
