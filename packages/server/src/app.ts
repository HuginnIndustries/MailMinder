/**
 * The MailMinder HTTP API (Hono): mailbox CRUD, search, analytics, settings,
 * IMAP sync, and the agent session endpoints with SSE turn streaming.
 *
 * All routes live under /api. Authentication is an optional bearer token
 * (see config): when MAILMINDER_TOKEN is set, every /api request must carry
 * it as `Authorization: Bearer <token>`. The token is compared in constant
 * time, and query-string tokens are deliberately not accepted (they leak
 * into proxy and server logs); the web client deep-links capture a
 * `?token=` into localStorage on first load and then always uses the header.
 *
 * @module @mailminder/server/app
 */

import { timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { z } from 'zod'
import {
  SETTINGS_SECRET_MASK,
  mailActionKindSchema,
  mailCategorySchema,
  type MailAction,
  type MailCategory,
  type MailListOptions,
} from '@mailminder/shared'
import type { MailBackend } from '@mailminder/agent-core'
import type { AgentRuntime, AgentSseEvent } from './agent-runtime.ts'
import type { ImapSyncer, ImapConfig } from './imap.ts'
import type { LlamaCppManager } from './llamacpp.ts'
import type { Store } from './store.ts'
import type { ServerConfig } from './config.ts'

/** The pieces the app needs, assembled by index.ts. */
export interface AppServices {
  config: ServerConfig
  store: Store
  /** Full mail backend (agent-facing shape) — mailbox routes go through it so IMAP mirroring applies to UI actions too. */
  backend: MailBackend
  imap: ImapSyncer
  runtime: AgentRuntime
  /** Built-in llama.cpp helper: local model library + managed llama-server. */
  llamacpp: LlamaCppManager
  /** Rebuild the LLM route + restart the agent runtime after settings change. */
  restartAgentRuntime: () => Promise<void>
  /** Reconnect IMAP after settings change. Resolves { connected } state. */
  reconnectImap: () => Promise<{ configured: boolean; connected: boolean; error: string | null }>
}

// ── schemas ───────────────────────────────────────────────────────────────

const listQuery = z.object({
  folder: z.string().optional(),
  q: z.string().optional(),
  unread: z.enum(['1', 'true']).optional(),
  category: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
})

const actionsBody = z.object({
  actions: z.array(z.object({
    ids: z.array(z.string().min(1)).min(1),
    action: mailActionKindSchema,
    folder: z.string().optional(),
  })),
})

const categoriesBody = z.object({
  ids: z.array(z.string().min(1)),
  category: mailCategorySchema,
})

/**
 * The MCP/agent summary-write route's body: summary ≤ 4000 chars, at most 5
 * highlights of ≤ 500 chars each (Phase 1 work item 4).
 */
const summariesBody = z.object({
  entries: z.array(z.object({
    id: z.string().min(1),
    summary: z.string().min(1).max(4000),
    highlights: z.array(z.string().max(500)).max(5).optional(),
  })),
})

const settingsBody = z.object({
  imap_host: z.string().optional(),
  imap_port: z.coerce.number().int().min(1).max(65535).optional(),
  imap_tls: z.enum(['implicit', 'starttls', 'none']).optional(),
  imap_user: z.string().optional(),
  imap_pass: z.string().optional(),
  imap_folders: z.array(z.string().min(1)).optional(),
  llm_provider: z.string().min(1).optional(),
  llm_base_url: z.string().optional(),
  llm_model: z.string().min(1).optional(),
  llm_api_key: z.string().optional(),
  // Declared context capacity for the route's models (tokens); '' clears it
  // back to the env/default fallback (the settings form sends '' for empty).
  llm_context_window: z.union([z.coerce.number().int().min(1), z.literal('')]).optional(),
})

const messageBody = z.object({ text: z.string().min(1).max(20_000) })

const llamaDownloadBody = z.object({
  repo: z.string().min(3).max(200),
  file: z.string().min(6).max(500),
})

const llamaCancelBody = z.object({ id: z.string().min(1).max(50) })

const llamaStartBody = z.object({
  model: z.string().min(6).max(300),
  contextWindow: z.number().int().min(1).optional(),
})

const llamaDeleteBody = z.object({ file: z.string().min(6).max(300) })

const approvalBody = z.object({
  callId: z.string().min(1),
  decision: z.enum(['allow', 'deny']),
})

// ── helpers ───────────────────────────────────────────────────────────────

/**
 * Settings as exposed to clients: stored secrets (IMAP password, LLM API key)
 * are never echoed — each comes back as the mask sentinel when set and as ''
 * when unset, so the settings form can prefill empty fields.
 */
export function publicSettings(raw: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw }
  out.imap_pass = raw.imap_pass !== undefined && raw.imap_pass !== '' ? SETTINGS_SECRET_MASK : ''
  out.llm_api_key = raw.llm_api_key !== undefined && raw.llm_api_key !== '' ? SETTINGS_SECRET_MASK : ''
  if (raw.imap_folders !== undefined) {
    try {
      out.imap_folders = JSON.parse(raw.imap_folders)
    } catch {
      out.imap_folders = ['INBOX']
    }
  } else {
    out.imap_folders = ['INBOX']
  }
  return out
}

/** Build the IMAP connection config from settings, or null when unset. */
export function imapConfigFromSettings(raw: Record<string, string>): ImapConfig | null {
  const host = raw.imap_host ?? ''
  const user = raw.imap_user ?? ''
  if (host === '' || user === '') return null
  let folders: string[] = ['INBOX']
  try {
    const parsed: unknown = JSON.parse(raw.imap_folders ?? '[]')
    if (Array.isArray(parsed) && parsed.length > 0) folders = parsed.filter((f): f is string => typeof f === 'string')
  } catch {
    // fall back to the default
  }
  return {
    host,
    port: Number.parseInt(raw.imap_port ?? '993', 10) || 993,
    tls: (raw.imap_tls === 'starttls' || raw.imap_tls === 'none' ? raw.imap_tls : 'implicit'),
    user,
    pass: raw.imap_pass ?? '',
    folders,
  }
}

/** Constant-time string compare (constant-time over the shorter length, then a length check). */
function constantTimeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  if (ab.length !== bb.length) return false
  return timingSafeEqual(ab, bb)
}

function sseEncode(event: AgentSseEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}

function sseEncodeDone(): string {
  return `event: done\ndata: {}\n\n`
}

/** Build one Hono app around the given services. */
export function createApp(services: AppServices): Hono {
  const { config, store, imap, runtime } = services
  const app = new Hono()

  app.use('/api/*', async (c, next) => {
    if (config.token !== '') {
      const header = c.req.header('authorization') ?? ''
      const bearer = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : ''
      if (!constantTimeEqual(bearer, config.token)) {
        return c.json({ error: 'unauthorized' }, 401)
      }
    }
    await next()
  })

  // ── health / overview ────────────────────────────────────────────────

  app.get('/api/health', (c) => c.json({ ok: true, name: 'mailminder', version: '0.1.0' }))

  app.get('/api/overview', async (c) => {
    const settings = store.readSettings()
    const imapConfig = imapConfigFromSettings(settings)
    return c.json({
      mailbox: await services.backend.overview(),
      imap: {
        configured: imapConfig !== null,
        connected: imap.connected,
      },
      llm: {
        provider: settings.llm_provider || config.llm.provider,
        model: settings.llm_model || config.llm.model,
      },
      seeded: store.count() > 0,
    })
  })

  // ── mailbox ──────────────────────────────────────────────────────────

  app.get('/api/mailbox', (c) => {
    const query = Object.fromEntries(
      Object.entries(c.req.queries()).map(([key, values]) => [key, values[0]]),
    )
    const parsed = listQuery.safeParse(query)
    if (!parsed.success) return c.json({ error: 'invalid query' }, 400)
    const q = parsed.data
    const options: MailListOptions = {
      folder: q.folder,
      query: q.q,
      unreadOnly: q.unread !== undefined,
      category: q.category !== undefined && mailCategorySchema.safeParse(q.category).success ? (q.category as MailCategory) : undefined,
      limit: q.limit,
      offset: q.offset,
    }
    // total = all matches for the current filters, so the client can paginate
    // (items is just one page of it).
    return c.json({ items: store.list(options), total: store.countList(options) })
  })

  app.get('/api/mailbox/folders', (c) => c.json({ folders: store.folders() }))

  app.get('/api/mailbox/:id', (c) => {
    const email = store.read(c.req.param('id'))
    if (email === null) return c.json({ error: 'message not found' }, 404)
    return c.json({ email, summary: store.summaryFor(email.id) })
  })

  app.post('/api/mailbox/actions', async (c) => {
    const body = actionsBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid body' }, 400)
    // Go through the mail backend (not the store directly) so that IMAP
    // mirroring applies to UI actions exactly as it does to agent actions.
    const results = await services.backend.applyActions(body.data.actions as MailAction[])
    return c.json({ results })
  })

  app.post('/api/mailbox/categories', async (c) => {
    const body = categoriesBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid body' }, 400)
    const updated = store.setCategory(body.data.ids, body.data.category)
    return c.json({ updated })
  })

  /**
   * Persist AI-written summaries (MCP's save_email_summary is the first
   * client). Unknown ids must fail gracefully: with `foreign_keys = ON` an
   * orphan insert would throw, so entries whose message does not exist are
   * filtered out first — the `saved` count tells the caller what landed.
   */
  app.post('/api/mailbox/summaries', async (c) => {
    const body = summariesBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid body' }, 400)
    const entries = body.data.entries
      .filter(e => store.read(e.id) !== null)
      .map(e => ({ id: e.id, summary: e.summary, highlights: e.highlights ?? [] }))
    const saved = await services.backend.saveSummaries(entries)
    return c.json({ saved: saved.length })
  })

  app.get('/api/search', (c) => {
    const q = c.req.query('q') ?? ''
    const limit = Number.parseInt(c.req.query('limit') ?? '25', 10)
    return c.json({ items: store.search(q, Number.isFinite(limit) ? limit : 25) })
  })

  app.get('/api/stats', (c) => {
    const days = Number.parseInt(c.req.query('days') ?? '30', 10)
    return c.json(store.stats(Number.isFinite(days) && days > 0 ? days : 30))
  })

  // ── agent sessions ───────────────────────────────────────────────────

  app.get('/api/sessions', (c) => c.json({ sessions: runtime.listSessions() }))

  app.post('/api/sessions', async (c) => {
    const id = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
    await runtime.createSession(id)
    return c.json({ id }, 201)
  })

  app.delete('/api/sessions/:id', async (c) => {
    await runtime.deleteSession(c.req.param('id'))
    return c.json({ ok: true })
  })

  /**
   * Answer one open approval question (destructive mail actions). The
   * runtime resolves the held tool call: 'allow' grants that one call,
   * 'deny' refuses it. 404 when the session is unknown. 409 — with NOTHING
   * stored — when the callId has no open question on this session: it was
   * never announced here via `approval/asked`, its question already settled
   * (answer, timeout, or cancellation), or the question belongs to a
   * different session. A decision for an announced question whose dispatch
   * has not registered yet is stashed briefly (seconds, TTL'd) and applied
   * when the question opens.
   */
  app.post('/api/sessions/:id/approval', async (c) => {
    const id = c.req.param('id')
    const body = approvalBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid body' }, 400)
    if (!runtime.hasSession(id)) return c.json({ error: 'session not found' }, 404)
    const resolved = runtime.resolveApproval(id, body.data.callId, body.data.decision)
    if (!resolved) return c.json({ error: 'no open approval for this call' }, 409)
    return c.json({ resolved: true })
  })

  /**
   * Run one user turn and stream it as SSE. Events: start, text, message,
   * tool-call, tool-result, approval-request, turn-end, error, done.
   */
  app.post('/api/sessions/:id/messages', async (c) => {
    const id = c.req.param('id')
    const body = messageBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'text is required' }, 400)
    const text = body.data.text.trim()
    if (text === '') return c.json({ error: 'text is required' }, 400)
    if (runtime.listSessions().find(s => s.id === id)?.running) {
      return c.json({ error: 'session is already running' }, 409)
    }

    try {
      await runtime.createSession(id)
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 500)
    }

    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // The runtime emits `start` itself on turn start; nothing is queued here.
        const queue: string[] = []
        let closed = false
        const flush = (): void => {
          if (closed || queue.length === 0) return
          const chunk = queue.shift()
          if (chunk !== undefined) {
            try {
              controller.enqueue(encoder.encode(chunk))
            } catch {
              closed = true
            }
          }
        }
        const push = (encoded: string): void => {
          if (!closed) {
            queue.push(encoded)
            flush()
          }
        }
        const off = runtime.subscribe(id, event => push(sseEncode(event)))
        const onAbort = (): void => {
          off()
          if (!closed) {
            closed = true
            try {
              controller.close()
            } catch {
              // already closed
            }
          }
        }
        c.req.raw.signal.addEventListener('abort', onAbort, { once: true })
        void (async () => {
          try {
            await runtime.send(id, text)
          } catch {
            // the error event was already emitted by the runtime
          } finally {
            off()
            push(sseEncodeDone())
            if (!closed) {
              closed = true
              try {
                controller.close()
              } catch {
                // client went away
              }
            }
            c.req.raw.signal.removeEventListener('abort', onAbort)
          }
        })()
      },
    })

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    })
  })

  // ── llama.cpp helper ─────────────────────────────────────────────────
  // The built-in local model runtime: library, Hugging Face downloads, and
  // the managed llama-server process. All state stays inside the data dir;
  // the managed server binds loopback only.

  app.get('/api/llamacpp/status', async (c) => c.json(await services.llamacpp.status()))

  app.get('/api/llamacpp/hf/search', async (c) => {
    const q = (c.req.query('q') ?? '').trim()
    if (q === '') return c.json({ models: [] })
    try {
      return c.json({ models: await services.llamacpp.searchHf(q) })
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 502)
    }
  })

  app.get('/api/llamacpp/hf/files', async (c) => {
    const repo = (c.req.query('repo') ?? '').trim()
    try {
      return c.json({ files: await services.llamacpp.listHfFiles(repo) })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return c.json({ error: message }, message === 'invalid repo id' ? 400 : 502)
    }
  })

  app.post('/api/llamacpp/download', async (c) => {
    const body = llamaDownloadBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid body' }, 400)
    try {
      return c.json({ download: services.llamacpp.startDownload(body.data.repo, body.data.file) }, 201)
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 400)
    }
  })

  app.post('/api/llamacpp/download/cancel', async (c) => {
    const body = llamaCancelBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid body' }, 400)
    if (!services.llamacpp.cancelDownload(body.data.id)) {
      return c.json({ error: 'no such download in flight' }, 404)
    }
    return c.json({ ok: true })
  })

  app.post('/api/llamacpp/models/delete', async (c) => {
    const body = llamaDeleteBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid body' }, 400)
    if (!services.llamacpp.deleteModel(body.data.file)) {
      return c.json({ error: 'model not found' }, 404)
    }
    return c.json({ ok: true })
  })

  app.post('/api/llamacpp/server/start', async (c) => {
    const body = llamaStartBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid body' }, 400)
    try {
      return c.json({ server: services.llamacpp.startServer(body.data.model, body.data.contextWindow) })
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 409)
    }
  })

  app.post('/api/llamacpp/server/stop', (c) => c.json({ server: services.llamacpp.stopServer() }))

  // ── settings ─────────────────────────────────────────────────────────

  app.get('/api/settings', (c) => c.json(publicSettings(store.readSettings())))

  app.put('/api/settings', async (c) => {
    const body = settingsBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid body' }, 400)
    const current = store.readSettings()
    const patch: Record<string, string> = {}
    const input = body.data
    if (input.imap_host !== undefined) patch.imap_host = input.imap_host
    if (input.imap_port !== undefined) patch.imap_port = String(input.imap_port)
    if (input.imap_tls !== undefined) patch.imap_tls = input.imap_tls
    if (input.imap_user !== undefined) patch.imap_user = input.imap_user
    // Secrets: an empty value or the mask sentinel means "leave unchanged" —
    // the form prefills empty, and a stale client may echo the mask.
    if (input.imap_pass !== undefined && input.imap_pass !== '' && input.imap_pass !== SETTINGS_SECRET_MASK) {
      patch.imap_pass = input.imap_pass
    }
    if (input.imap_folders !== undefined) patch.imap_folders = JSON.stringify(input.imap_folders)
    if (input.llm_provider !== undefined) patch.llm_provider = input.llm_provider
    if (input.llm_base_url !== undefined) patch.llm_base_url = input.llm_base_url
    if (input.llm_model !== undefined) patch.llm_model = input.llm_model
    // '' clears the declaration (falls back to env/default); a number stores
    // as a string like every other settings row.
    if (input.llm_context_window !== undefined) patch.llm_context_window = String(input.llm_context_window)
    if (input.llm_api_key !== undefined && input.llm_api_key !== '' && input.llm_api_key !== SETTINGS_SECRET_MASK) {
      patch.llm_api_key = input.llm_api_key
    }
    store.writeSettings(patch)

    const merged = store.readSettings()
    const llmChanged = Object.keys(patch).some(k => k.startsWith('llm_'))
    const imapChanged = Object.keys(patch).some(k => k.startsWith('imap_'))
    if (llmChanged) await services.restartAgentRuntime()
    const imapState = imapChanged ? await services.reconnectImap() : {
      configured: imapConfigFromSettings(merged) !== null,
      connected: imap.connected,
      error: null,
    }
    return c.json({ ok: true, agentRestarted: llmChanged, imap: imapState })
  })

  // ── sync & demo ──────────────────────────────────────────────────────

  app.post('/api/sync', async (c) => {
    const settings = store.readSettings()
    const imapConfig = imapConfigFromSettings(settings)
    if (imapConfig === null) return c.json({ error: 'IMAP is not configured' }, 409)
    try {
      if (!imap.connected) await imap.connect(imapConfig)
      const result = await imap.sync(store, config.imapInitialSyncLimit)
      return c.json({ result })
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 502)
    }
  })

  app.post('/api/demo/seed', async (c) => {
    const { seedDemoMailbox } = await import('./seed.ts')
    const seeded = seedDemoMailbox(store)
    return c.json({ seeded })
  })

  // Fallback for unknown API routes.
  app.notFound((c: Context) => c.json({ error: 'not found' }, 404))
  app.onError((error, c) => {
    const message = error instanceof Error ? error.message : String(error)
    return c.json({ error: message }, 500)
  })

  return app
}
