/**
 * HTTP API tests around the routes the code review fixed: settings secret
 * masking (H2/H3), UI actions going through the mail backend (H1b),
 * header-only bearer auth (L5), and mailbox totals (M6).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SETTINGS_SECRET_MASK, type MailAction, type MailAttachment } from '@mailminder/shared'
import { createApp, type AppServices } from '../src/app.ts'
import { LlamaCppManager } from '../src/llamacpp.ts'
import { Store } from '../src/store.ts'
import { createMailBackend } from '../src/backend.ts'
import type { MailBackend } from '@mailminder/agent-core'
import type { ImapSyncer } from '../src/imap.ts'
import type { AgentRuntime } from '../src/agent-runtime.ts'
import type { ServerConfig } from '../src/config.ts'

function makeEmail(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    messageId: `<${id}@example.com>`,
    folder: 'INBOX',
    inReplyTo: null,
    subject: `subject ${id}`,
    sender: 'alice@example.com',
    senderName: 'Alice',
    recipient: 'you@localhost',
    snippet: '',
    bodyText: `body ${id}`,
    bodyHtml: null,
    attachments: [] as MailAttachment[],
    receivedAt: new Date().toISOString(),
    unread: true,
    flagged: false,
    category: null,
    ...overrides,
  }
}

interface Harness {
  app: ReturnType<typeof createApp>
  store: Store
  actionCalls: Array<readonly MailAction[]>
  restarted: { count: number }
  approvalDecisions: Array<{ sessionId: string; callId: string; decision: string }>
}

function makeHarness(token = ''): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'mailminder-app-'))
  const store = new Store(join(dir, 'app.db'))

  const config: ServerConfig = {
    host: '127.0.0.1',
    port: 0,
    dataDir: dir,
    token,
    llm: { provider: 'llamacpp', baseURL: 'http://127.0.0.1:8837/v1', model: 'local', apiKey: '' },
    imapInitialSyncLimit: 500,
    llamaCppPort: 8837,
    llamaExtraArgs: [],
  }

  // The real store-backed backend, with a spy on applyActions so the tests
  // can prove UI actions are routed through it (not the store directly).
  const base = createMailBackend(store)
  const actionCalls: Array<readonly MailAction[]> = []
  const backend: MailBackend = {
    ...base,
    applyActions: (actions: readonly MailAction[]) => {
      actionCalls.push(actions)
      return base.applyActions(actions)
    },
  }

  const restarted = { count: 0 }
  const approvalDecisions: Array<{ sessionId: string; callId: string; decision: string }> = []
  const services: AppServices = {
    config,
    store,
    backend,
    imap: { connected: false } as unknown as ImapSyncer,
    runtime: {
      listSessions: () => [{ id: 's_known', running: false }],
      createSession: async () => {},
      deleteSession: async () => {},
      subscribe: () => () => {},
      send: async () => {},
      hasSession: (id: string) => id === 's_known',
      resolveApproval: (sessionId: string, callId: string, decision: string) => {
        // Unknown call ids have no open question → 409, nothing recorded.
        if (callId === 'call_missing') return false
        approvalDecisions.push({ sessionId, callId, decision })
        return true
      },
    } as unknown as AgentRuntime,
    llamacpp: new LlamaCppManager({
      modelsDir: join(dir, 'models'),
      port: 8837,
      // No network in tests: HF lookups resolve to an empty catalog.
      fetchImpl: async () => new Response('[]', { status: 200 }),
    }),
    restartAgentRuntime: async () => {
      restarted.count += 1
    },
    reconnectImap: async () => ({ configured: false, connected: false, error: null }),
  }

  return { app: createApp(services), store, actionCalls, restarted, approvalDecisions }
}

async function json(res: Response | Promise<Response>): Promise<Record<string, unknown>> {
  const response = await res
  return (await response.json()) as Record<string, unknown>
}

let harness: Harness

beforeEach(() => {
  harness = makeHarness()
})

afterEach(() => {
  harness.store.close()
})

describe('settings endpoints', () => {
  it('GET masks both stored secrets', async () => {
    harness.store.writeSettings({ imap_pass: 'imap-secret', llm_api_key: 'sk-live-123' })
    const body = await json(harness.app.request('/api/settings'))
    expect(body.imap_pass).toBe(SETTINGS_SECRET_MASK)
    expect(body.llm_api_key).toBe(SETTINGS_SECRET_MASK)
  })

  it('GET leaves unset secrets empty (not masked)', async () => {
    const body = await json(harness.app.request('/api/settings'))
    expect(body.imap_pass).toBe('')
    expect(body.llm_api_key).toBe('')
  })

  it('PUT keeps stored secrets when the client sends "" or the mask sentinel', async () => {
    harness.store.writeSettings({ imap_pass: 'old-pass', llm_api_key: 'old-key' })

    // "" means "leave unchanged" (the form prefills empty).
    let res = await harness.app.request('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ imap_pass: '', llm_api_key: '' }),
    })
    expect(res.status).toBe(200)
    expect(harness.store.readSettings().imap_pass).toBe('old-pass')
    expect(harness.store.readSettings().llm_api_key).toBe('old-key')

    // A stale client echoing back the mask it was given must not clobber it.
    res = await harness.app.request('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ imap_pass: SETTINGS_SECRET_MASK, llm_api_key: SETTINGS_SECRET_MASK }),
    })
    expect(res.status).toBe(200)
    expect(harness.store.readSettings().imap_pass).toBe('old-pass')
    expect(harness.store.readSettings().llm_api_key).toBe('old-key')

    // A real new value still applies.
    res = await harness.app.request('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ imap_pass: 'new-pass', llm_api_key: 'new-key' }),
    })
    expect(res.status).toBe(200)
    expect(harness.store.readSettings().imap_pass).toBe('new-pass')
    expect(harness.store.readSettings().llm_api_key).toBe('new-key')

    // The response never echoes either secret in clear.
    const after = await json(harness.app.request('/api/settings'))
    expect(after.imap_pass).toBe(SETTINGS_SECRET_MASK)
    expect(after.llm_api_key).toBe(SETTINGS_SECRET_MASK)
  })

  it('PUT restarts the agent runtime only when LLM settings change', async () => {
    await harness.app.request('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ imap_user: 'u@example.com' }),
    })
    expect(harness.restarted.count).toBe(0)

    await harness.app.request('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ llm_model: 'qwen2.5' }),
    })
    expect(harness.restarted.count).toBe(1)
  })

  it('PUT accepts, clears, and rejects llm_context_window; GET echoes it raw', async () => {
    // A real declaration stores as a string (like every settings row)…
    let res = await harness.app.request('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ llm_context_window: 131072 }),
    })
    expect(res.status).toBe(200)
    expect((await res.json() as { agentRestarted: boolean }).agentRestarted).toBe(true)
    expect(harness.store.readSettings().llm_context_window).toBe('131072')
    expect((await json(harness.app.request('/api/settings'))).llm_context_window).toBe('131072')

    // …an empty string clears it back to the env/default fallback…
    res = await harness.app.request('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ llm_context_window: '' }),
    })
    expect(res.status).toBe(200)
    expect(harness.store.readSettings().llm_context_window).toBe('')
    expect((await json(harness.app.request('/api/settings'))).llm_context_window).toBe('')

    // …and garbage (non-integer, zero, negative) is a 400, never a silent store.
    // (Coercion mirrors imap_port: '1e5' coerces to a valid 100000 and stores
    // as '100000' — deterministic, so it belongs with the accepted forms.)
    for (const bad of ['abc', '0', '-1', '131072.5']) {
      res = await harness.app.request('/api/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ llm_context_window: bad }),
      })
      expect(res.status, `expected 400 for ${JSON.stringify(bad)}`).toBe(400)
    }
    expect(harness.store.readSettings().llm_context_window).toBe('')
  })
})

describe('mailbox actions route (H1b)', () => {
  it('routes UI actions through the mail backend (so IMAP mirroring applies)', async () => {
    harness.store.upsertEmail(makeEmail('a'))
    const res = await harness.app.request('/api/mailbox/actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ actions: [{ ids: ['a'], action: 'read' }] }),
    })
    expect(res.status).toBe(200)
    expect(harness.actionCalls).toHaveLength(1)
    expect(harness.actionCalls[0]).toEqual([{ ids: ['a'], action: 'read' }])
    // …and the effect is real:
    expect(harness.store.read('a')?.unread).toBe(false)
  })

  it('rejects invalid action batches', async () => {
    const res = await harness.app.request('/api/mailbox/actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ actions: [{ ids: [], action: 'read' }] }),
    })
    expect(res.status).toBe(400)
    expect(harness.actionCalls).toHaveLength(0)
  })
})

describe('bearer auth (L5)', () => {
  it('rejects when no token header is present (and ignores query tokens)', async () => {
    const secured = makeHarness('top-secret-token')
    expect((await secured.app.request('/api/health')).status).toBe(401)

    // Query-string tokens must NOT authenticate (they leak into logs).
    expect((await secured.app.request('/api/health?token=top-secret-token')).status).toBe(401)

    // Wrong token.
    const bad = await secured.app.request('/api/health', { headers: { authorization: 'Bearer wrong' } })
    expect(bad.status).toBe(401)

    // Correct header token.
    const good = await secured.app.request('/api/health', { headers: { authorization: 'Bearer top-secret-token' } })
    expect(good.status).toBe(200)
    secured.store.close()
  })

  it('leaves the API open when no token is configured', async () => {
    expect((await harness.app.request('/api/health')).status).toBe(200)
  })
})

describe('approval endpoint (FU3)', () => {
  it('resolves a pending approval on a known session', async () => {
    const res = await harness.app.request('/api/sessions/s_known/approval', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callId: 'call_1', decision: 'allow' }),
    })
    expect(res.status).toBe(200)
    expect(harness.approvalDecisions).toEqual([{ sessionId: 's_known', callId: 'call_1', decision: 'allow' }])
  })

  it('404s for an unknown session and 400s for a bad body', async () => {
    expect((await harness.app.request('/api/sessions/s_unknown/approval', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callId: 'call_1', decision: 'allow' }),
    })).status).toBe(404)

    expect((await harness.app.request('/api/sessions/s_known/approval', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callId: '', decision: 'allow' }),
    })).status).toBe(400)

    expect((await harness.app.request('/api/sessions/s_known/approval', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callId: 'call_1', decision: 'maybe' }),
    })).status).toBe(400)
    expect(harness.approvalDecisions).toHaveLength(0)
  })

  it('409s when the call has no open question', async () => {
    const res = await harness.app.request('/api/sessions/s_known/approval', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callId: 'call_missing', decision: 'deny' }),
    })
    expect(res.status).toBe(409)
    // The decision was never recorded.
    expect(harness.approvalDecisions).toHaveLength(0)
  })
})

describe('mailbox route totals (M6)', () => {
  it('returns one page plus the total for the current filters', async () => {
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      harness.store.upsertEmail(makeEmail(id, { unread: id !== 'e' }))
    }
    const body = await json(harness.app.request('/api/mailbox?limit=2'))
    expect(body.items).toHaveLength(2)
    expect(body.total).toBe(5)

    const filtered = await json(harness.app.request('/api/mailbox?unread=1&limit=1'))
    expect(filtered.items).toHaveLength(1)
    expect(filtered.total).toBe(4) // 'e' is read

    const query = await json(harness.app.request('/api/mailbox?q=subject%20c&limit=10'))
    expect(query.items).toHaveLength(1)
    expect(query.total).toBe(1)
  })
})

describe('summaries route (Phase 1 work item 4)', () => {
  it('saves summaries through the mail backend and returns the saved count', async () => {
    harness.store.upsertEmail(makeEmail('a'))
    harness.store.upsertEmail(makeEmail('b'))
    const res = await harness.app.request('/api/mailbox/summaries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        entries: [
          { id: 'a', summary: 'about a', highlights: ['h1', 'h2'] },
          { id: 'b', summary: 'about b' },
        ],
      }),
    })
    expect(res.status).toBe(200)
    expect(await json(res)).toEqual({ saved: 2 })
    const summaryA = harness.store.summaryFor('a')
    expect(summaryA).toMatchObject({ id: 'a', summary: 'about a', highlights: ['h1', 'h2'] })
  })

  it('rejects unknown ids gracefully — 200 with only the known ones saved', async () => {
    harness.store.upsertEmail(makeEmail('known'))
    const res = await harness.app.request('/api/mailbox/summaries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entries: [
        { id: 'known', summary: 'kept' },
        { id: 'ghost', summary: 'dropped' },
      ] }),
    })
    expect(res.status).toBe(200)
    expect(await json(res)).toEqual({ saved: 1 })
    expect(harness.store.summaryFor('known')).not.toBeNull()

    // Unknown-only batches save nothing but still answer, not error.
    const ghostOnly = await harness.app.request('/api/mailbox/summaries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entries: [{ id: 'ghost', summary: 'dropped' }] }),
    })
    expect(ghostOnly.status).toBe(200)
    expect(await json(ghostOnly)).toEqual({ saved: 0 })
    expect(harness.store.summaryFor('ghost')).toBeNull()
  })

  it('rejects oversized or malformed entries with 400', async () => {
    // summary over 4000 chars
    const long = await harness.app.request('/api/mailbox/summaries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entries: [{ id: 'a', summary: 'x'.repeat(4001) }] }),
    })
    expect(long.status).toBe(400)

    // more than 5 highlights
    const many = await harness.app.request('/api/mailbox/summaries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entries: [{ id: 'a', summary: 's', highlights: ['', '', '', '', '', ''] }] }),
    })
    expect(many.status).toBe(400)

    // a highlight over 500 chars
    const longHighlight = await harness.app.request('/api/mailbox/summaries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entries: [{ id: 'a', summary: 's', highlights: ['x'.repeat(501)] }] }),
    })
    expect(longHighlight.status).toBe(400)

    // missing id / not JSON at all
    expect((await harness.app.request('/api/mailbox/summaries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entries: [{ summary: 'no id' }] }),
    })).status).toBe(400)
    expect((await harness.app.request('/api/mailbox/summaries', { method: 'POST', body: 'not-json' })).status).toBe(400)
  })
})
