/**
 * Typed client for the MailMinder API. Same-origin through the Next.js
 * rewrite, so no base URL is needed. An optional bearer token is captured
 * once from `?token=` (deep links) into localStorage and sent as an
 * `Authorization` header on every request — the server no longer accepts
 * the token in the query string. Every method throws an `ApiError` with the
 * server's message.
 *
 * @module @/lib/api
 */

import type {
  MailAction,
  MailActionResultEntry,
  MailCategory,
  MailEmail,
  MailListItem,
  MailListOptions,
  MailStats,
  MailSummary,
} from '@mailminder/shared'

// ── token handling ────────────────────────────────────────────────────────

const TOKEN_KEY = 'mailminder_token'

/** Capture a one-time ?token= from the URL into localStorage (client only). */
export function captureToken(): void {
  if (typeof window === 'undefined') return
  const params = new URLSearchParams(window.location.search)
  const token = params.get('token')
  if (token !== null && token !== '') {
    localStorage.setItem(TOKEN_KEY, token)
    // Strip it from the address bar without a reload.
    const url = new URL(window.location.href)
    url.searchParams.delete('token')
    window.history.replaceState({}, '', url.toString())
  }
}

function token(): string | null {
  if (typeof window === 'undefined') return null
  // Capture a one-time ?token= synchronously before the first request reads
  // localStorage (idempotent: it only acts while ?token= is present).
  captureToken()
  return localStorage.getItem(TOKEN_KEY)
}

// ── core fetch ────────────────────────────────────────────────────────────

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const auth = token()
  if (auth !== null) headers.set('Authorization', `Bearer ${auth}`)
  const res = await fetch(path, { ...init, headers })
  if (!res.ok) {
    let message = `HTTP ${res.status}`
    try {
      const data = (await res.json()) as { error?: string }
      if (data.error !== undefined) message = data.error
    } catch {
      // non-JSON error body
    }
    throw new ApiError(res.status, message)
  }
  return (await res.json()) as T
}

// ── mailbox ───────────────────────────────────────────────────────────────

export interface Overview {
  mailbox: string
  imap: { configured: boolean; connected: boolean }
  llm: { provider: string; model: string }
  seeded: boolean
}

export function getOverview(): Promise<Overview> {
  return request<Overview>('/api/overview')
}

export interface MailPage {
  items: MailListItem[]
  /** Total number of messages matching the current filters (not the page length). */
  total: number
}

export function listMailbox(options: MailListOptions = {}): Promise<MailPage> {
  const params = new URLSearchParams()
  if (options.folder !== undefined) params.set('folder', options.folder)
  if (options.query !== undefined) params.set('q', options.query)
  if (options.unreadOnly) params.set('unread', '1')
  if (options.category !== undefined) params.set('category', options.category)
  if (options.limit !== undefined) params.set('limit', String(options.limit))
  if (options.offset !== undefined) params.set('offset', String(options.offset))
  const qs = params.toString()
  return request<MailPage>(`/api/mailbox${qs ? `?${qs}` : ''}`)
}

export function listFolders(): Promise<{ folders: string[] }> {
  return request<{ folders: string[] }>('/api/mailbox/folders')
}

export function readEmail(id: string): Promise<{ email: MailEmail; summary: MailSummary | null }> {
  return request<{ email: MailEmail; summary: MailSummary | null }>(`/api/mailbox/${id}`)
}

export function applyMailActions(actions: MailAction[]): Promise<{ results: MailActionResultEntry[] }> {
  return request<{ results: MailActionResultEntry[] }>('/api/mailbox/actions', {
    method: 'POST',
    body: JSON.stringify({ actions }),
  })
}

export function setMailCategories(ids: string[], category: MailCategory): Promise<{ updated: number }> {
  return request<{ updated: number }>('/api/mailbox/categories', {
    method: 'POST',
    body: JSON.stringify({ ids, category }),
  })
}

export function searchMail(query: string, limit = 25): Promise<{ items: MailListItem[] }> {
  const qs = new URLSearchParams({ q: query, limit: String(limit) }).toString()
  return request<{ items: MailListItem[] }>(`/api/search?${qs}`)
}

export function getStats(days = 30): Promise<MailStats> {
  return request<MailStats>(`/api/stats?days=${days}`)
}

// ── agent sessions ────────────────────────────────────────────────────────

export interface SessionInfo {
  id: string
  running: boolean
}

export function listSessions(): Promise<{ sessions: SessionInfo[] }> {
  return request<{ sessions: SessionInfo[] }>('/api/sessions')
}

export function createSession(): Promise<{ id: string }> {
  return request<{ id: string }>('/api/sessions', { method: 'POST' })
}

export function deleteSession(id: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/sessions/${id}`, { method: 'DELETE' })
}

/**
 * Answer a pending approval question (destructive mail action). `allow`
 * grants that one call; `deny` refuses it. Throws ApiError(409) when the
 * question is no longer open (already answered or the turn moved on).
 */
export function respondApproval(
  id: string,
  callId: string,
  decision: 'allow' | 'deny',
): Promise<{ resolved: boolean }> {
  return request<{ resolved: boolean }>(`/api/sessions/${id}/approval`, {
    method: 'POST',
    body: JSON.stringify({ callId, decision }),
  })
}

export type AgentStreamEvent =
  | { type: 'start' }
  | { type: 'text'; text: string }
  | { type: 'message'; text: string }
  | { type: 'tool-call'; callId: string; name: string; arguments: string }
  | { type: 'tool-result'; callId: string; isError: boolean; text: string }
  | { type: 'approval-request'; callId: string; toolName: string; reason: string }
  | { type: 'turn-end'; reason: string }
  | { type: 'error'; message: string }

/**
 * Run one agent turn, streaming SSE events to `onEvent`. Resolves when the
 * stream closes (the server ends the stream with a `data: {}` frame — the
 * promise settling is the "done" signal). Pass `signal` to abort mid-turn;
 * the reader then rejects with an `AbortError`. The token rides in the
 * Authorization header — this is fetch, not EventSource.
 */
export async function sendSessionMessage(
  id: string,
  text: string,
  onEvent: (event: AgentStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const auth = token()
  if (auth !== null) headers.Authorization = `Bearer ${auth}`

  const res = await fetch(`/api/sessions/${id}/messages`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text }),
    signal,
  })
  if (!res.ok || res.body === null) {
    let message = `HTTP ${res.status}`
    try {
      const data = (await res.json()) as { error?: string }
      if (data.error !== undefined) message = data.error
    } catch {
      // non-JSON
    }
    throw new ApiError(res.status, message)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    // SSE frames are separated by a blank line.
    let sep: number
    while ((sep = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, sep)
      buffer = buffer.slice(sep + 2)
      for (const line of frame.split('\n')) {
        if (!line.startsWith('data:')) continue
        const payload = line.slice('data:'.length).trim()
        if (payload === '' || payload === '{}') continue
        try {
          const event = JSON.parse(payload) as AgentStreamEvent
          onEvent(event)
        } catch {
          // keepalive or partial frame — skip
        }
      }
    }
  }
}

/** Prompt that asks the agent to summarize one specific email. */
export function summarizePrompt(emailId: string): string {
  return (
    `Summarize the email with id "${emailId}". ` +
    'Use read_email to load it, then use save_email_summary to persist a concise ' +
    'summary (2-4 sentences) plus up to 3 short highlights. Reply with the summary text.'
  )
}

// ── settings / sync / demo ────────────────────────────────────────────────

export interface ImapSettingsView {
  imap_host?: string
  imap_port?: number
  imap_tls?: 'implicit' | 'starttls' | 'none'
  imap_user?: string
  imap_pass?: string
  imap_folders?: string[]
  llm_provider?: string
  llm_base_url?: string
  llm_model?: string
  llm_api_key?: string
  /** Declared context capacity (tokens), stored as a string; '' when cleared. */
  llm_context_window?: string
  [key: string]: unknown
}

export function getSettings(): Promise<ImapSettingsView> {
  return request<ImapSettingsView>('/api/settings')
}

export interface SettingsResult {
  ok: boolean
  agentRestarted: boolean
  imap: { configured: boolean; connected: boolean; error: string | null }
}

export function putSettings(patch: Record<string, unknown>): Promise<SettingsResult> {
  return request<SettingsResult>('/api/settings', { method: 'PUT', body: JSON.stringify(patch) })
}

export interface SyncResultView {
  folders: Array<{
    folder: string
    fetched: number
    stored: number
    error: string | null
    /** Messages in this folder that failed to parse (0 when none). */
    parseFailures?: number
  }>
  newMessages: number
  durationMs: number
}

export function runSync(): Promise<{ result: SyncResultView }> {
  return request<{ result: SyncResultView }>('/api/sync', { method: 'POST' })
}

export function seedDemo(): Promise<{ seeded: number }> {
  return request<{ seeded: number }>('/api/demo/seed', { method: 'POST' })
}

// ── llama.cpp helper ──────────────────────────────────────────────────────

export interface LlamaLocalModel {
  file: string
  sizeBytes: number
  modifiedAt: number
}

export interface LlamaHfModel {
  repo: string
  downloads: number
  likes: number
  updatedAt: string
}

export interface LlamaHfFile {
  path: string
  sizeBytes: number
}

export interface LlamaDownload {
  id: string
  repo: string
  file: string
  totalBytes: number
  receivedBytes: number
  status: 'downloading' | 'done' | 'error' | 'cancelled'
  error: string | null
}

export interface LlamaServerState {
  state: 'stopped' | 'starting' | 'running' | 'error'
  model: string | null
  port: number
  error: string | null
}

export interface LlamaStatus {
  binary: { found: boolean; path: string | null }
  server: LlamaServerState
  models: LlamaLocalModel[]
  downloads: LlamaDownload[]
}

export function getLlamaStatus(): Promise<LlamaStatus> {
  return request<LlamaStatus>('/api/llamacpp/status')
}

export function searchLlamaModels(query: string): Promise<{ models: LlamaHfModel[] }> {
  const qs = new URLSearchParams({ q: query }).toString()
  return request<{ models: LlamaHfModel[] }>(`/api/llamacpp/hf/search?${qs}`)
}

export function listLlamaFiles(repo: string): Promise<{ files: LlamaHfFile[] }> {
  const qs = new URLSearchParams({ repo }).toString()
  return request<{ files: LlamaHfFile[] }>(`/api/llamacpp/hf/files?${qs}`)
}

export function startLlamaDownload(repo: string, file: string): Promise<{ download: LlamaDownload }> {
  return request<{ download: LlamaDownload }>('/api/llamacpp/download', {
    method: 'POST',
    body: JSON.stringify({ repo, file }),
  })
}

export function cancelLlamaDownload(id: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/api/llamacpp/download/cancel', {
    method: 'POST',
    body: JSON.stringify({ id }),
  })
}

export function deleteLlamaModel(file: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/api/llamacpp/models/delete', {
    method: 'POST',
    body: JSON.stringify({ file }),
  })
}

export function startLlamaServer(model: string, contextWindow?: number): Promise<{ server: LlamaServerState }> {
  return request<{ server: LlamaServerState }>('/api/llamacpp/server/start', {
    method: 'POST',
    body: JSON.stringify({ model, ...(contextWindow !== undefined ? { contextWindow } : {}) }),
  })
}

export function stopLlamaServer(): Promise<{ server: LlamaServerState }> {
  return request<{ server: LlamaServerState }>('/api/llamacpp/server/stop', { method: 'POST' })
}
