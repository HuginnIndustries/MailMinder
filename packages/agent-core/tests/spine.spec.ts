import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { mailSpine } from '../src/index.ts'
import type { MailBackend } from '../src/index.ts'
import type { MailAction, MailActionResultEntry, MailCategory, MailEmail, MailListItem, MailListOptions, MailStats, MailSummary } from '@mailminder/shared'

/** One canned inbox row. */
function item(id: string, subject: string, unread: boolean): MailListItem {
  return {
    id,
    folder: 'INBOX',
    subject,
    sender: 'sender@example.com',
    senderName: 'Sender',
    snippet: `snippet for ${subject}`,
    receivedAt: '2026-01-15T10:00:00Z',
    unread,
    flagged: false,
    category: null,
    summarized: false,
  }
}

const EMPTY_STATS: MailStats = {
  total: 3,
  unread: 2,
  flagged: 0,
  byFolder: { INBOX: { total: 3, unread: 2 } },
  byCategory: {
    personal: 0, work: 0, finance: 0, newsletters: 0,
    receipts: 0, promotions: 0, social: 0, other: 0,
  },
  uncategorized: 3,
  topSenders: [],
  daily: [],
  summariesPerDay: [],
}

/** In-memory mail backend that records every call for assertions. */
class FakeMailBackend implements MailBackend {
  readonly listCalls: MailListOptions[] = []
  readonly searchCalls: { query: string; limit?: number }[] = []
  readonly categoryCalls: Array<{ ids: readonly string[]; category: MailCategory }> = []
  readonly summaryCalls: { id: string; summary: string; highlights: string[] }[][] = []
  readonly actionCalls: MailAction[][] = []
  items = [item('m1', 'Invoice #42', true), item('m2', 'Weekly digest', true), item('m3', 'Old news', false)]
  /** Trash is a real folder on this fake, mirroring the soft-delete behavior. */
  readonly trashItems: MailListItem[] = []

  async list(options?: MailListOptions): Promise<MailListItem[]> {
    this.listCalls.push(options ?? {})
    let rows = [...this.items]
    if (options?.folder !== undefined) rows = rows.filter(r => r.folder === options.folder)
    if (options?.unreadOnly) rows = rows.filter(r => r.unread)
    if (options?.category !== undefined) rows = rows.filter(r => r.category === options.category)
    if (options?.query) {
      const q = options.query.toLowerCase()
      rows = rows.filter(r => (r.subject + r.sender + r.snippet).toLowerCase().includes(q))
    }
    const offset = options?.offset ?? 0
    const limit = options?.limit ?? 25
    return rows.slice(offset, offset + limit)
  }
  async read(id: string): Promise<MailEmail | null> {
    const base = this.items.find(i => i.id === id)
    if (base === undefined) return null
    return { ...base, to: 'me@example.com', cc: '', bodyText: `Body of ${base.subject}`, bodyHtml: null, attachments: [] }
  }
  async search(query: string, limit?: number): Promise<MailListItem[]> {
    this.searchCalls.push({ query, limit })
    return this.items.filter(r => (r.subject + r.sender).toLowerCase().includes(query.toLowerCase())).slice(0, limit ?? 25)
  }
  async setCategory(ids: readonly string[], category: MailCategory): Promise<{ updated: number }> {
    this.categoryCalls.push({ ids, category })
    for (const row of this.items) if (ids.includes(row.id)) row.category = category
    return { updated: ids.length }
  }
  async saveSummaries(entries: readonly { id: string; summary: string; highlights: string[] }[]): Promise<MailSummary[]> {
    this.summaryCalls.push([...entries])
    return entries.map(e => ({ id: e.id, summary: e.summary, highlights: e.highlights, updatedAt: new Date().toISOString() }))
  }
  async applyActions(actions: readonly MailAction[]): Promise<MailActionResultEntry[]> {
    this.actionCalls.push([...actions])
    const results: MailActionResultEntry[] = []
    for (const action of actions) {
      for (const id of action.ids) {
        const row = this.items.find(r => r.id === id)
        if (row === undefined) { results.push({ id, applied: false, error: 'not found' }); continue }
        if (action.action === 'read') row.unread = false
        if (action.action === 'unread') row.unread = true
        if (action.action === 'flag') row.flagged = true
        if (action.action === 'unflag') row.flagged = false
        // Soft delete: move to the local Trash folder (recoverable), never a
        // hard removal — mirroring the real store's delete semantics.
        if (action.action === 'delete') {
          const removed = this.items.filter(r => r.id === id)
          this.items = this.items.filter(r => r.id !== id)
          for (const r of removed) { r.folder = 'Trash'; this.trashItems.push(r) }
        }
        if (action.action === 'move' && action.folder !== undefined) row.folder = action.folder
        results.push({ id, applied: true })
      }
    }
    return results
  }
  async stats(): Promise<MailStats> {
    return EMPTY_STATS
  }
  async overview(): Promise<string> {
    const unread = this.items.filter(r => r.unread).length
    return `${this.items.length} messages, ${unread} unread`
  }
}

interface CapturedRequest {
  model: string
  messages: unknown[]
  hasTools: boolean
  toolNames: string[]
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', chunk => { data += String(chunk) })
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}

/** One scripted OpenAI-compatible chat.completion.chunk SSE body. */
function sseBody(chunks: unknown[]): string {
  const lines = chunks.map(c => `data: ${JSON.stringify(c)}`).join('\n\n')
  return `${lines}\n\ndata: [DONE]\n\n`
}

function toolCallChunk(callId: string, name: string, argumentsJson: string): unknown[] {
  const parts: string[] = []
  for (let i = 0; i < argumentsJson.length; i += 3) {
    parts.push(argumentsJson.slice(i, i + 3))
  }
  const chunks: unknown[] = [{
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'mock-model',
    choices: [{
      index: 0,
      delta: {
        role: 'assistant',
        tool_calls: [{
          index: 0,
          id: callId,
          type: 'function',
          function: { name, arguments: parts[0] },
        }],
      },
      finish_reason: null,
    }],
  }]
  for (const part of parts.slice(1)) {
    chunks.push({
      id: 'chatcmpl-1',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'mock-model',
      choices: [{
        index: 0,
        delta: { tool_calls: [{ index: 0, function: { arguments: part } }] },
        finish_reason: null,
      }],
    })
  }
  chunks.push({
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'mock-model',
    choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
  })
  return chunks
}

function textChunk(text: string): unknown[] {
  return [
    {
      id: 'chatcmpl-2',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'mock-model',
      choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
    },
    {
      id: 'chatcmpl-2',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'mock-model',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    },
    {
      id: 'chatcmpl-2',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'mock-model',
      choices: [],
      usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
    },
  ]
}

/**
 * Spin up a local OpenAI-compatible server answering a fixed script of SSE
 * bodies, one per request.
 */
async function startMockOpenAiServer(script: string[]): Promise<{ server: Server; url: string; requests: CapturedRequest[] }> {
  const requests: CapturedRequest[] = []
  let call = 0
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
      return
    }
    const body = JSON.parse(await readBody(req)) as {
      model?: string
      messages?: unknown[]
      tools?: Array<{ function?: { name?: string } }>
    }
    requests.push({
      model: body.model ?? '',
      messages: body.messages ?? [],
      hasTools: body.tools !== undefined,
      toolNames: (body.tools ?? []).map(t => t.function?.name ?? ''),
    })
    const bodyText = script[call]
    call += 1
    if (bodyText === undefined) {
      res.writeHead(500, { 'content-type': 'text/plain' })
      res.end('script exhausted')
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(bodyText)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  return { server, url: `http://127.0.0.1:${address.port}`, requests }
}

/** Race a promise against a deadline so a hung agent fails the test. */
async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

describe('mailSpine (end to end)', () => {
  let mock: { server: Server; url: string; requests: CapturedRequest[] } | undefined
  let sessionLogDir: string

  afterEach(async () => {
    mock?.server.close()
    mock = undefined
    if (sessionLogDir !== undefined) {
      await rm(sessionLogDir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('runs a user turn through the agent loop, executes a mail tool, and logs the exchange', async () => {
    const backend = new FakeMailBackend()
    const { server, url, requests } = await startMockOpenAiServer([
      sseBody(toolCallChunk('call_1', 'list_emails', JSON.stringify({ unreadOnly: true, limit: 25 }))),
      sseBody(textChunk('You have 2 unread messages.')),
    ])
    mock = { server, url, requests }
    sessionLogDir = await mkdtemp(join(tmpdir(), 'mailminder-sessions-'))

    const ctx = new Context()
    await ctx.plugin(mailSpine, {
      adapter: { routes: [{ provider: 'mock', baseURL: `${url}/v1`, displayName: 'Mock' }] },
      mail: backend,
      sessionLogDir,
    })
    // Let child fibers settle.
    await new Promise(resolve => setTimeout(resolve, 50))

    const events: Array<{ type: string; data: unknown }> = []
    const off = ctx.on('session/event', (_session, event) => {
      events.push({ type: event.type, data: event.data })
    })

    const handle = await withTimeout(
      ctx.agents.create({
        sessionId: SessionId('mailminder-test-1'),
        meta: { cwd: process.cwd() },
        agentOptions: { provider: 'mock', model: 'mock-model' },
      }),
      15000,
      'agents.create',
    )

    await withTimeout(
      (async () => {
        handle.agent.followup(createUserMessage({
          content: [{ type: 'text', text: 'Show me my unread mail' }],
          source: { kind: 'user' },
        }))
        await handle.agent.whenIdle()
      })(),
      15000,
      'followup',
    )
    off()
    await handle.dispose()

    // The tool actually ran against the backend with the model's arguments.
    expect(backend.listCalls.length).toBe(1)
    expect(backend.listCalls[0]?.unreadOnly).toBe(true)

    // The model saw the tool schemas on its first call.
    expect(requests.length).toBe(2)
    expect(requests[0]?.hasTools).toBe(true)
    expect(requests[0]?.toolNames).toContain('list_emails')
    expect(requests[0]?.toolNames).toContain('apply_email_actions')

    // The second model call replayed the conversation including the tool result.
    const secondMessages = requests[1]?.messages as Array<{ role?: string; content?: unknown }>
    const roles = secondMessages.map(m => m.role)
    expect(roles).toContain('tool')
    const toolMessage = secondMessages.find(m => m.role === 'tool')
    expect(String(toolMessage?.content ?? '')).toContain('2 message(s)')

    // Session events recorded the full exchange.
    const types = events.map(e => e.type)
    expect(types).toContain('turn/start')
    expect(types).toContain('user/message')
    expect(types).toContain('tool/call')
    expect(types).toContain('tool/result')
    expect(types).toContain('assistant/message')
    expect(types).toContain('turn/end')
    const toolCall = events.find(e => e.type === 'tool/call')?.data as { name: string; arguments: string } | undefined
    expect(toolCall?.name).toBe('list_emails')
    expect(JSON.parse(toolCall?.arguments ?? '{}')).toEqual({ unreadOnly: true, limit: 25 })
    const assistantMessage = events
      .filter(e => e.type === 'assistant/message')
      .at(-1)?.data as { message: { content: Array<{ type: string; text?: string }> } } | undefined
    const finalText = assistantMessage?.message.content
      .filter(b => b.type === 'text')
      .map(b => b.text ?? '')
      .join('')
    expect(finalText).toBe('You have 2 unread messages.')

    expect(handle.agent.status).toBe('idle')
  }, 30000)

  it('applies batched email actions through the tool', async () => {
    const backend = new FakeMailBackend()
    const { server, url, requests } = await startMockOpenAiServer([
      sseBody(toolCallChunk('call_2', 'apply_email_actions', JSON.stringify({
        actions: [{ ids: ['m1'], action: 'archive' }, { ids: ['m2'], action: 'read' }],
      }))),
      sseBody(textChunk('Done.')),
    ])
    mock = { server, url, requests }
    sessionLogDir = await mkdtemp(join(tmpdir(), 'mailminder-sessions-'))

    const ctx = new Context()
    await ctx.plugin(mailSpine, {
      adapter: { routes: [{ provider: 'mock', baseURL: `${url}/v1`, displayName: 'Mock' }] },
      mail: backend,
      sessionLogDir,
    })
    await new Promise(resolve => setTimeout(resolve, 50))

    const handle = await withTimeout(
      ctx.agents.create({
        sessionId: SessionId('mailminder-test-2'),
        meta: { cwd: process.cwd() },
        agentOptions: { provider: 'mock', model: 'mock-model' },
      }),
      15000,
      'agents.create',
    )
    await withTimeout(
      (async () => {
        handle.agent.followup(createUserMessage({
          content: [{ type: 'text', text: 'Archive the invoice and mark the digest read' }],
          source: { kind: 'user' },
        }))
        await handle.agent.whenIdle()
      })(),
      15000,
      'followup',
    )
    await handle.dispose()

    expect(backend.actionCalls.length).toBe(1)
    expect(backend.actionCalls[0]).toEqual([
      { ids: ['m1'], action: 'archive' },
      { ids: ['m2'], action: 'read' },
    ])
    expect(backend.items.find(r => r.id === 'm1')?.folder).toBe('INBOX') // archive is a no-op on the fake
    expect(backend.items.find(r => r.id === 'm2')?.unread).toBe(false)
  }, 30000)

  it('routes an approved delete as a recoverable soft delete (M1 + FU3)', async () => {
    const backend = new FakeMailBackend()
    const { server, url, requests } = await startMockOpenAiServer([
      sseBody(toolCallChunk('call_3', 'apply_email_actions', JSON.stringify({
        actions: [{ ids: ['m3'], action: 'delete' }],
      }))),
      sseBody(textChunk('Moved to Trash — you can still recover it.')),
    ])
    mock = { server, url, requests }
    sessionLogDir = await mkdtemp(join(tmpdir(), 'mailminder-sessions-'))

    const ctx = new Context()
    await ctx.plugin(mailSpine, {
      adapter: { routes: [{ provider: 'mock', baseURL: `${url}/v1`, displayName: 'Mock' }] },
      mail: backend,
      sessionLogDir,
    })
    // A test answerer that grants the approval (the web UI plays this role
    // in the real deployment). The ask must be visible to it with the exact
    // tool call identity.
    const asks: Array<{ toolName: string; callId: string; reason?: string }> = []
    ctx.on('approval/request', (req) => {
      asks.push({ toolName: req.toolName, callId: String(req.callId ?? ''), reason: req.reason })
      return Promise.resolve('allowed-once')
    })
    await new Promise(resolve => setTimeout(resolve, 50))

    const events: Array<{ type: string; data: unknown }> = []
    const off = ctx.on('session/event', (_session, event) => {
      events.push({ type: event.type, data: event.data })
    })
    const handle = await withTimeout(
      ctx.agents.create({
        sessionId: SessionId('mailminder-test-3'),
        meta: { cwd: process.cwd() },
        agentOptions: { provider: 'mock', model: 'mock-model' },
      }),
      15000,
      'agents.create',
    )
    await withTimeout(
      (async () => {
        handle.agent.followup(createUserMessage({
          content: [{ type: 'text', text: 'Delete the old news message' }],
          source: { kind: 'user' },
        }))
        await handle.agent.whenIdle()
      })(),
      15000,
      'followup',
    )
    off()
    await handle.dispose()

    // The approval ask fired for exactly this tool call, with a human reason.
    expect(asks.length).toBe(1)
    expect(asks[0]?.toolName).toBe('apply_email_actions')
    expect(asks[0]?.callId).toBe('call_3')
    expect(asks[0]?.reason).toContain('delete')
    // …and the session log carries the audited ask/outcome pair.
    const asked = events.find(e => e.type === 'approval/asked')
    expect(asked).toBeDefined()
    expect((asked?.data as { callId?: string }).callId).toBe('call_3')
    const decided = events.find(e => e.type === 'approval/decided')
    expect(decided).toBeDefined()
    expect((decided?.data as { id: string; outcome: string }).id).toBe((asked?.data as { id: string }).id)
    expect((decided?.data as { outcome: string }).outcome).toBe('allowed-once')

    // The approved delete reached the backend as a delete action…
    expect(backend.actionCalls.length).toBe(1)
    expect(backend.actionCalls[0]).toEqual([{ ids: ['m3'], action: 'delete' }])
    // …and it is a soft delete: the message is in the local Trash folder,
    // not hard-removed, so it stays recoverable.
    expect(backend.items.find(r => r.id === 'm3')).toBeUndefined()
    const inTrash = backend.trashItems.find(r => r.id === 'm3')
    expect(inTrash?.folder).toBe('Trash')
    expect(backend.items.length).toBe(2)
  }, 30000)

  it('denies a destructive action fail-closed when no approval answerer is composed (FU3)', async () => {
    const backend = new FakeMailBackend()
    const { server, url, requests } = await startMockOpenAiServer([
      sseBody(toolCallChunk('call_4', 'apply_email_actions', JSON.stringify({
        actions: [{ ids: ['m3'], action: 'delete' }],
      }))),
      sseBody(textChunk('The delete was not approved, so the message stays put.')),
    ])
    mock = { server, url, requests }
    sessionLogDir = await mkdtemp(join(tmpdir(), 'mailminder-sessions-'))

    const ctx = new Context()
    await ctx.plugin(mailSpine, {
      adapter: { routes: [{ provider: 'mock', baseURL: `${url}/v1`, displayName: 'Mock' }] },
      mail: backend,
      sessionLogDir,
    })
    await new Promise(resolve => setTimeout(resolve, 50))

    const events: Array<{ type: string; data: unknown }> = []
    const off = ctx.on('session/event', (_session, event) => {
      events.push({ type: event.type, data: event.data })
    })
    const handle = await withTimeout(
      ctx.agents.create({
        sessionId: SessionId('mailminder-test-4'),
        meta: { cwd: process.cwd() },
        agentOptions: { provider: 'mock', model: 'mock-model' },
      }),
      15000,
      'agents.create',
    )
    await withTimeout(
      (async () => {
        handle.agent.followup(createUserMessage({
          content: [{ type: 'text', text: 'Delete the old news message' }],
          source: { kind: 'user' },
        }))
        await handle.agent.whenIdle()
      })(),
      15000,
      'followup',
    )
    off()
    await handle.dispose()

    // The destructive call never reached the backend.
    expect(backend.actionCalls.length).toBe(0)
    expect(backend.items.find(r => r.id === 'm3')).toBeDefined()
    expect(backend.trashItems.length).toBe(0)

    // The tool result carries the fail-closed denial reason, and the session
    // log records the audited ask with the 'unavailable' outcome.
    const toolResult = events.find(e => e.type === 'tool/result')
    expect(toolResult).toBeDefined()
    expect(JSON.stringify(toolResult?.data)).toContain('no approval channel is available')
    const asked = events.find(e => e.type === 'approval/asked')
    expect((asked?.data as { callId?: string }).callId).toBe('call_4')
    const decided = events.find(e => e.type === 'approval/decided')
    expect((decided?.data as { id: string; outcome: string }).id).toBe((asked?.data as { id: string }).id)
    expect((decided?.data as { outcome: string }).outcome).toBe('unavailable')
  }, 30000)

  it('honors a rejected approval: the destructive batch is refused (FU3)', async () => {
    const backend = new FakeMailBackend()
    const { server, url, requests } = await startMockOpenAiServer([
      sseBody(toolCallChunk('call_5', 'apply_email_actions', JSON.stringify({
        actions: [{ ids: ['m1'], action: 'move', folder: 'Trash' }],
      }))),
      sseBody(textChunk('Understood — I did not move it.')),
    ])
    mock = { server, url, requests }
    sessionLogDir = await mkdtemp(join(tmpdir(), 'mailminder-sessions-'))

    const ctx = new Context()
    await ctx.plugin(mailSpine, {
      adapter: { routes: [{ provider: 'mock', baseURL: `${url}/v1`, displayName: 'Mock' }] },
      mail: backend,
      sessionLogDir,
    })
    // A test answerer that simulates the user pressing "Deny".
    ctx.on('approval/request', () => Promise.resolve('rejected'))
    await new Promise(resolve => setTimeout(resolve, 50))

    const events: Array<{ type: string; data: unknown }> = []
    const off = ctx.on('session/event', (_session, event) => {
      events.push({ type: event.type, data: event.data })
    })
    const handle = await withTimeout(
      ctx.agents.create({
        sessionId: SessionId('mailminder-test-5'),
        meta: { cwd: process.cwd() },
        agentOptions: { provider: 'mock', model: 'mock-model' },
      }),
      15000,
      'agents.create',
    )
    await withTimeout(
      (async () => {
        handle.agent.followup(createUserMessage({
          content: [{ type: 'text', text: 'Move the invoice to Trash' }],
          source: { kind: 'user' },
        }))
        await handle.agent.whenIdle()
      })(),
      15000,
      'followup',
    )
    off()
    await handle.dispose()

    // The move never reached the backend…
    expect(backend.actionCalls.length).toBe(0)
    expect(backend.items.find(r => r.id === 'm1')?.folder).toBe('INBOX')
    // …the denial names the user rejection, and the audit pair records it.
    const toolResult = events.find(e => e.type === 'tool/result')
    expect(JSON.stringify(toolResult?.data)).toContain('the user rejected')
    const decided = events.find(e => e.type === 'approval/decided')
    expect((decided?.data as { outcome: string }).outcome).toBe('rejected')
  }, 30000)
})
