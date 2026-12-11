/**
 * The MailMinder HTTP API client for the MCP server. One thin, typed wrapper
 * over the REST surface — this process opens no database and imports no
 * server code (one writer, one policy gate: the MailMinder server owns the
 * SQLite store, the IMAP connection, and the approval policy).
 *
 * Every request carries `X-MailMinder-Client: mcp` so the server can
 * attribute MCP traffic in future audit logging, and `Authorization: Bearer`
 * when a token is configured. Errors surface as {@link ApiError} with the
 * server's own message; there are no retries — the MCP client owns retry UX.
 *
 * @module @mailminder/mcp-server/client
 */

import type {
  MailAction,
  MailActionResultEntry,
  MailCategory,
  MailEmail,
  MailListOptions,
  MailStats,
  MailSummary,
} from '@mailminder/shared'

/** Wire shape of GET /api/overview (not in @mailminder/shared). */
export interface OverviewResult {
  mailbox: string
  imap: { configured: boolean; connected: boolean }
  llm: { provider: string; model: string }
  seeded: boolean
}

/** Wire shape of GET /api/mailbox: one page plus the unfiltered total. */
export interface MailListPage {
  items: import('@mailminder/shared').MailListItem[]
  total: number
}

/** Wire shape of GET /api/mailbox/:id. */
export interface ReadEmailResult {
  email: MailEmail
  summary: MailSummary | null
}

/** One folder's sync outcome (mirrors the server's ImapSyncResult). */
export interface FolderSyncOutcome {
  folder: string
  fetched: number
  stored: number
  parseFailures: number
  error: string | null
}

/** Wire shape of POST /api/sync (local type — shared has no sync contract). */
export interface SyncOutcome {
  folders: FolderSyncOutcome[]
  newMessages: number
  durationMs: number
}

/** One summary entry as the summaries round-trip accepts it. */
export interface MailSummaryInput {
  id: string
  summary: string
  highlights: string[]
}

/** An error response from the API, carrying the server's message and status. */
export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

export interface MailMinderClientOptions {
  /** API base, no trailing slash (e.g. http://127.0.0.1:8787). */
  baseUrl: string
  /** Bearer token, sent as Authorization when non-empty. */
  token?: string
  /** Request timeout in milliseconds. Default 15 s (spec). */
  timeoutMs?: number
  /** fetch implementation override (tests inject fakes). */
  fetch?: typeof fetch
}

/**
 * Thin typed client over the MailMinder REST API. Holds no state beyond its
 * configuration; every call is an independent HTTP round-trip.
 */
export class MailMinderClient {
  private readonly baseUrl: string
  private readonly token: string
  private readonly timeoutMs: number
  private readonly doFetch: typeof fetch

  constructor(options: MailMinderClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.token = options.token ?? ''
    this.timeoutMs = options.timeoutMs ?? 15_000
    this.doFetch = options.fetch ?? globalThis.fetch
  }

  /** GET /api/overview — mailbox line + imap/llm status. */
  async overview(): Promise<OverviewResult> {
    return await this.request<OverviewResult>('/api/overview')
  }

  /** GET /api/mailbox with filters; returns one page plus the total. */
  async list(options?: Partial<MailListOptions>): Promise<{
    items: import('@mailminder/shared').MailListItem[]
    total: number
  }> {
    const params = new URLSearchParams()
    if (options?.folder !== undefined) params.set('folder', options.folder)
    if (options?.query !== undefined) params.set('q', options.query)
    if (options?.unreadOnly) params.set('unread', '1')
    if (options?.category !== undefined) params.set('category', options.category)
    if (options?.limit !== undefined) params.set('limit', String(options.limit))
    if (options?.offset !== undefined) params.set('offset', String(options.offset))
    const qs = params.toString()
    return await this.request<{ items: import('@mailminder/shared').MailListItem[]; total: number }>(
      qs === '' ? '/api/mailbox' : `/api/mailbox?${qs}`,
    )
  }

  /** GET /api/mailbox?q= — the thin search alias (query + limit only). */
  async search(query: string, limit?: number): Promise<{
    items: import('@mailminder/shared').MailListItem[]
    total: number
  }> {
    const params = new URLSearchParams({ q: query })
    if (limit !== undefined) params.set('limit', String(limit))
    return await this.request<{ items: import('@mailminder/shared').MailListItem[]; total: number }>(
      `/api/mailbox?${params.toString()}`,
    )
  }

  /** GET /api/mailbox/:id; null when the message does not exist (404). */
  async readEmail(id: string): Promise<ReadEmailResult | null> {
    try {
      return await this.request<ReadEmailResult>(`/api/mailbox/${encodeURIComponent(id)}`)
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null
      throw error
    }
  }

  /** GET /api/stats?days=. */
  async stats(days?: number): Promise<MailStats> {
    const qs = days !== undefined ? `?days=${days}` : ''
    return await this.request<MailStats>(`/api/stats${qs}`)
  }

  /** POST /api/mailbox/categories → { updated }. */
  async setCategory(ids: readonly string[], category: MailCategory): Promise<{ updated: number }> {
    return await this.request<{ updated: number }>('/api/mailbox/categories', {
      method: 'POST',
      body: JSON.stringify({ ids: [...ids], category }),
    })
  }

  /** POST /api/mailbox/summaries → { saved }. */
  async saveSummaries(entries: readonly MailSummaryInput[]): Promise<{ saved: number }> {
    return await this.request<{ saved: number }>('/api/mailbox/summaries', {
      method: 'POST',
      body: JSON.stringify({ entries: entries.map(e => ({ ...e })) }),
    })
  }

  /** POST /api/mailbox/actions → per-message results. */
  async applyActions(actions: readonly MailAction[]): Promise<MailActionResultEntry[]> {
    const body = await this.request<{ results: MailActionResultEntry[] }>('/api/mailbox/actions', {
      method: 'POST',
      body: JSON.stringify({ actions: actions.map(a => ({ ...a })) }),
    })
    return body.results
  }

  /** POST /api/sync → per-folder fetched/stored/failures. */
  async syncMailbox(): Promise<SyncOutcome> {
    const body = await this.request<{ result: SyncOutcome }>('/api/sync', { method: 'POST' })
    return body.result
  }

  /**
   * One JSON request to the API. Sends the bearer token when configured and
   * the `X-MailMinder-Client: mcp` attribution header on every request.
   */
  private async request<T>(path: string, init?: { method?: string; body?: string }): Promise<T> {
    const headers: Record<string, string> = {
      'X-MailMinder-Client': 'mcp',
      ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(this.token !== '' ? { authorization: `Bearer ${this.token}` } : {}),
    }
    const response = await this.doFetch(`${this.baseUrl}${path}`, {
      method: init?.method ?? 'GET',
      headers,
      body: init?.body,
      signal: AbortSignal.timeout(this.timeoutMs),
    })
    if (!response.ok) throw await errorFrom(response)
    if (response.status === 204) return undefined as T
    return (await response.json()) as T
  }
}

/** Surface the server's error message as a first-class ApiError. */
async function errorFrom(response: Response): Promise<ApiError> {
  let message = `${response.status} ${response.statusText}`.trim()
  try {
    const body = (await response.json()) as { error?: unknown }
    if (typeof body?.error === 'string' && body.error !== '') message = body.error
  } catch {
    // Non-JSON error body — keep the status-line message.
  }
  return new ApiError(response.status, message)
}