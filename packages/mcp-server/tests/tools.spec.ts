/**
 * Tool-layer tests over the real MCP protocol: an McpServer with the
 * MailMinder tools connected to an SDK Client via InMemoryTransport, with
 * the HTTP client's fetch stubbed. Covers the registration set, read-only
 * mode (mutating tools absent — never stubbed), annotations, zod rejection
 * of bad input, server-error surfacing, and handler text output.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import type { MailStats } from '@mailminder/shared'
import { MailMinderClient } from '../src/client.ts'
import { ALL_TOOL_NAMES, MUTATING_TOOLS, registerMailTools } from '../src/tools.ts'

const READ_TOOLS = ['mail_overview', 'list_emails', 'search_emails', 'read_email', 'get_mail_stats']

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function listItem(id: string, overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id,
    folder: 'INBOX',
    subject: `subject ${id}`,
    sender: 'a@example.com',
    senderName: 'Alice',
    snippet: `snippet of ${id}`,
    receivedAt: '2026-01-01T00:00:00Z',
    unread: true,
    flagged: false,
    category: null,
    summarized: false,
    ...overrides,
  }
}

const STATS: MailStats = {
  total: 12,
  unread: 4,
  flagged: 1,
  byFolder: { INBOX: { total: 12, unread: 4 } },
  byCategory: { work: 3, personal: 0, finance: 0, newsletters: 0, receipts: 0, promotions: 0, social: 0, other: 0 },
  uncategorized: 2,
  topSenders: [{ sender: 'a@example.com', count: 5 }],
  daily: [],
  summariesPerDay: [],
}

interface Session {
  call: (name: string, args?: Record<string, unknown>) => Promise<{ isError?: boolean; text: string }>
  callRejects: (name: string, args?: Record<string, unknown>) => Promise<unknown>
  tools: () => Promise<Tool[]>
  close: () => Promise<void>
}

/** Boot one MCP server + SDK client pair over an in-memory transport. */
async function makeSession(options: {
  readonly?: boolean
  respond: (url: string, init: RequestInit) => Response
}): Promise<Session> {
  const fakeFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) =>
    options.respond(String(url), init ?? {}))
  fakeFetch.mockName('fetch')
  const client = new MailMinderClient({ baseUrl: 'http://127.0.0.1:8787', fetch: fakeFetch as unknown as typeof fetch })
  const server = new McpServer({ name: 'mailminder-mcp', version: '0.0.0' })
  registerMailTools(server, client, options)
  const mcpClient = new Client({ name: 'test-client', version: '0.0.0' })
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await mcpClient.connect(clientTransport)
  return {
    async call(name, args = {}) {
      const result = (await mcpClient.callTool({ name, arguments: args })) as {
        isError?: boolean
        content?: Array<{ type: string; text?: string }>
      }
      const first = result.content?.[0]
      return {
        isError: result.isError,
        text: first?.type === 'text' && typeof first.text === 'string'
          ? first.text
          : JSON.stringify(result.content),
      }
    },
    async callRejects(name, args = {}) {
      return await mcpClient.callTool({ name, arguments: args }).catch((e: unknown) => e)
    },
    async tools() {
      return (await mcpClient.listTools()).tools as Tool[]
    },
    close: async () => {
      await mcpClient.close()
      await server.close()
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('registered tool surface', () => {
  it('registers every MailMinder tool by default (5 read + 4 mutating)', async () => {
    const s = await makeSession({ respond: () => json({}) })
    const tools = await s.tools()
    expect(tools.map(t => t.name).sort()).toEqual([...ALL_TOOL_NAMES].sort())
    expect(tools).toHaveLength(9)
    await s.close()
  })

  it('read-only mode: mutating tools are absent entirely, reads annotated readOnlyHint', async () => {
    const s = await makeSession({ readonly: true, respond: () => json({}) })
    const tools = await s.tools()
    const names = tools.map(t => t.name)
    for (const mutating of MUTATING_TOOLS) {
      expect(names, `${mutating} must not exist in read-only mode`).not.toContain(mutating)
    }
    expect(names.sort()).toEqual([...READ_TOOLS].sort())
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true)
    }
    await s.close()
  })

  it('apply_email_actions is annotated destructive (and its description states the policy)', async () => {
    const s = await makeSession({ respond: () => json({}) })
    const tools = await s.tools()
    const apply = tools.find(t => t.name === 'apply_email_actions')
    expect(apply?.annotations?.readOnlyHint).toBe(false)
    expect(apply?.annotations?.destructiveHint).toBe(true)
    expect(apply?.description).toContain('delete moves messages to the local Trash folder (recoverable); move changes folders.')
    expect(apply?.description).toContain('The client should confirm destructive batches with the user.')
    expect(apply?.description).toContain('Archive and delete also mark the messages as read.')
    await s.close()
  })

  it('set_email_category description recommends reading before categorizing', async () => {
    const s = await makeSession({ respond: () => json({}) })
    const tools = await s.tools()
    const setCategory = tools.find(t => t.name === 'set_email_category')
    expect(setCategory?.description).toContain('Read a message before categorizing it: list snippets rarely carry enough evidence to classify correctly.')
    await s.close()
  })
})

describe('tool handlers (mocked fetch)', () => {
  it('list_emails renders rows and reports the total', async () => {
    const s = await makeSession({
      respond: (url) => {
        expect(url).toBe('http://127.0.0.1:8787/api/mailbox?limit=2')
        return json({ items: [listItem('a', { unread: true }), listItem('b', { receivedAt: '2026-01-01T00:00:00.365Z' })], total: 5 })
      },
    })
    const { isError, text } = await s.call('list_emails', { limit: 2 })
    expect(isError).toBeUndefined()
    expect(text).toContain('2 of 5 message(s):')
    expect(text).toContain('- a | INBOX | 2026-01-01T00:00:00Z | from Alice <a@example.com> | "subject a" [unread]')
    // Row timestamps render to the second: milliseconds are token noise.
    expect(text).toContain('- b | INBOX | 2026-01-01T00:00:00Z | from Alice <a@example.com> | "subject b"')
    expect(text).not.toContain('.365')
    await s.close()
  })

  it('search_emails is a thin alias passing only the query and limit', async () => {
    const s = await makeSession({
      respond: (url) => {
        expect(url).toBe('http://127.0.0.1:8787/api/mailbox?q=invoice&limit=25')
        return json({ items: [], total: 0 })
      },
    })
    const { text } = await s.call('search_emails', { query: 'invoice' })
    expect(text).toContain('0 message(s) matched (total 0).')
    await s.close()
  })

  it('read_email clips long bodies, lists attachments, and includes saved summaries', async () => {
    const s = await makeSession({
      respond: (url) => {
        expect(url).toBe('http://127.0.0.1:8787/api/mailbox/e1')
        return json({
          email: listItem('e1', {
            bodyText: 'x'.repeat(9000),
            attachments: [{ filename: 'invoice.pdf', size: 3, contentType: 'application/pdf' }],
          }),
          summary: { id: 'sample', summary: 'it is about invoices', highlights: ['one', 'two'], updatedAt: '2026-01-02T00:00:00Z' },
        })
      },
    })
    const { text } = await s.call('read_email', { id: 'e1' })
    expect(text).toContain('From: Alice <a@example.com>')
    expect(text).toContain('Summary: it is about invoices')
    expect(text).toContain('Highlights: one | two')
    expect(text).toContain('[... truncated, 1000 more characters]')
    expect(text).toContain('Attachments: invoice.pdf')
    await s.close()
  })

  it('read_email says not found for unknown ids', async () => {
    const s = await makeSession({ respond: () => json({ error: 'message not found' }, 404) })
    const { text } = await s.call('read_email', { id: 'missing' })
    expect(text).toBe('Message not found.')
    await s.close()
  })

  it('get_mail_stats renders the compact snapshot', async () => {
    const s = await makeSession({
      respond: (url) => {
        expect(url).toBe('http://127.0.0.1:8787/api/stats?days=30')
        return json(STATS)
      },
    })
    const { text } = await s.call('get_mail_stats', { days: 30 })
    expect(text).toContain('12 message(s), 4 unread, 1 flagged.')
    expect(text).toContain('Folders: INBOX 12 (4 unread).')
    expect(text).toContain('Top senders: a@example.com (5).')
    await s.close()
  })

  it('mail_overview renders mailbox line plus imap/llm status', async () => {
    const s = await makeSession({
      respond: (url) => {
        expect(url).toBe('http://127.0.0.1:8787/api/overview')
        return json({ mailbox: '128 messages, 23 unread', imap: { configured: true, connected: false }, llm: { provider: 'ollama', model: 'llama3.1' }, seeded: true })
      },
    })
    const { text } = await s.call('mail_overview')
    expect(text).toContain('128 messages, 23 unread')
    expect(text).toContain('IMAP: configured but not connected')
    expect(text).toContain('LLM: ollama/llama3.1')
    expect(text).toContain('Mode: read-write')
    await s.close()
  })

  it('mail_overview reports read-only mode to a read-only client', async () => {
    const s = await makeSession({
      readonly: true,
      respond: (url) => {
        expect(url).toBe('http://127.0.0.1:8787/api/overview')
        return json({ mailbox: '128 messages, 23 unread', imap: { configured: false, connected: false }, llm: { provider: 'ollama', model: 'llama3.1' }, seeded: true })
      },
    })
    const { text } = await s.call('mail_overview')
    expect(text).toContain('Mode: read-only')
    await s.close()
  })

  it('server errors surface as isError text with the server message', async () => {
    const s = await makeSession({ respond: () => json({ error: 'IMAP is not configured' }, 409) })
    const { isError, text } = await s.call('sync_mailbox')
    expect(isError).toBe(true)
    expect(text).toContain('IMAP is not configured')
    await s.close()
  })

  it('set_email_category + save_email_summary + apply_email_actions reach the API', async () => {
    const seen: Array<string> = []
    const s = await makeSession({
      respond: (url, init) => {
        seen.push(`${init.method} ${url.replace('http://127.0.0.1:8787', '')} ${init.body ?? ''}`)
        if (url.endsWith('/actions')) return json({ results: [{ id: 'a', applied: true }, { id: 'zz', applied: false, error: 'message not found' }] })
        if (url.endsWith('/summaries')) return json({ saved: 1 })
        return json({ updated: 3 })
      },
    })
    const categorized = await s.call('set_email_category', { ids: ['a'], category: 'work' })
    expect(categorized.text).toBe('Categorized 3 message(s).')
    const saved = await s.call('save_email_summary', { entries: [{ id: 'a', summary: 's' }] })
    expect(saved.text).toBe('Saved 1 summary(ies).')
    const applied = await s.call('apply_email_actions', { actions: [{ ids: ['a'], action: 'read' }] })
    expect(applied.text).toBe('Applied 1 action(s); 1 failed: zz: message not found')
    expect(seen).toEqual([
      'POST /api/mailbox/categories {"ids":["a"],"category":"work"}',
      'POST /api/mailbox/summaries {"entries":[{"id":"a","summary":"s","highlights":[]}]}',
      'POST /api/mailbox/actions {"actions":[{"ids":["a"],"action":"read"}]}',
    ])
    await s.close()
  })
})

describe('input validation (zod via the SDK)', () => {
  it.each([
    ['list_emails', { limit: 500 }],
    ['list_emails', { category: 'nope' }],
    ['search_emails', {}],
    ['save_email_summary', { entries: [{ id: 'a', summary: '' }] }],
    ['save_email_summary', { entries: [{ id: 'a', summary: 'x'.repeat(4001) }] }],
    ['apply_email_actions', { actions: [{ ids: ['a'], action: 'purge' }] }],
  ])('rejects bad input for %s: %o', async (name, args) => {
    const s = await makeSession({ respond: () => json({}) })
    // The SDK surfaces input-validation failures as an error RESULT (not a
    // thrown protocol error) — the model sees isError text naming the tool.
    const thrown = await s.callRejects(name as string, args as Record<string, unknown>) as {
      isError?: boolean
      content?: Array<{ type: string; text?: string }>
    }
    expect(thrown.isError).toBe(true)
    expect(thrown.content?.[0]?.text).toContain(`Invalid arguments for tool ${name}`)
    await s.close()
  })
})