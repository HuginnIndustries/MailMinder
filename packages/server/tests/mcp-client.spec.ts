/**
 * Phase 1 integration test: the MCP client path end-to-end.
 *
 * Boots the REAL Hono app in-process (createApp with a temp Store — the
 * app.spec.ts pattern) over HTTP on an ephemeral loopback port, registers
 * the MailMinder tools on an MCP server with the real MailMinderClient
 * pointed at it, and drives list → read → categorize → summaries through
 * the actual MCP protocol (SDK Client over InMemoryTransport). Asserts the
 * database effect, not just the text round-trip.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import type { ServerType } from '@hono/node-server'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { MailMinderClient } from '@mailminder/mcp-server/client'
import { registerMailTools } from '@mailminder/mcp-server/tools'
import { createApp, type AppServices } from '../src/app.ts'
import { LlamaCppManager } from '../src/llamacpp.ts'
import { Store } from '../src/store.ts'
import { createMailBackend } from '../src/backend.ts'
import type { MailBackend } from '@mailminder/agent-core'
import type { ImapSyncer } from '../src/imap.ts'
import type { AgentRuntime } from '../src/agent-runtime.ts'
import type { ServerConfig } from '../src/config.ts'

interface SeededEmail {
  id: string
  messageId: string
  folder: string
  inReplyTo: null
  subject: string
  sender: string
  senderName: string
  recipient: string
  snippet: string
  bodyText: string
  bodyHtml: null
  attachments: never[]
  receivedAt: string
  unread: boolean
  flagged: boolean
  category: null
}

function makeEmail(id: string): SeededEmail {
  return {
    id,
    messageId: `<${id}@example.com>`,
    folder: 'INBOX',
    inReplyTo: null,
    subject: `subject ${id}`,
    sender: 'prod@example.com',
    senderName: 'Procurement',
    recipient: 'you@localhost',
    snippet: '',
    bodyText: `body of ${id}`,
    bodyHtml: null,
    attachments: [],
    receivedAt: new Date().toISOString(),
    unread: true,
    flagged: false,
    category: null,
  }
}

interface World {
  dir: string
  store: Store
  close: () => Promise<void>
  call: (name: string, args?: Record<string, unknown>) => Promise<{ isError?: boolean; text: string }>
}

/** Boot the real app over an ephemeral HTTP port + MCP server/client pair. */
async function bootWorld(token = '', clientToken = token): Promise<World> {
  const dir = mkdtempSync(join(tmpdir(), 'mailminder-mcp-e2e-'))
  const store = new Store(join(dir, 'e2e.db'))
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
  const services: AppServices = {
    config,
    store,
    backend: createMailBackend(store) as MailBackend,
    imap: { connected: false } as unknown as ImapSyncer,
    llamacpp: new LlamaCppManager({
      modelsDir: join(dir, 'models'),
      port: 8837,
      fetchImpl: async () => new Response('[]', { status: 200 }),
    }),
    runtime: {
      listSessions: () => [],
      createSession: async () => {},
      deleteSession: async () => {},
      subscribe: () => () => {},
      send: async () => {},
      hasSession: () => false,
      resolveApproval: () => false,
    } as unknown as AgentRuntime,
    restartAgentRuntime: async () => {},
    reconnectImap: async () => ({ configured: false, connected: false, error: null }),
  }
  const app = createApp(services)
  const httpServer: ServerType = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise<void>((resolve) => httpServer.once('listening', resolve))
  const address = httpServer.address()
  if (address === null || typeof address !== 'object') {
    store.close()
    rmSync(dir, { recursive: true, force: true })
    throw new Error('http server did not listen')
  }
  const baseUrl = `http://127.0.0.1:${address.port}`

  const mailClient = new MailMinderClient({ baseUrl, token: clientToken })
  const mcpServer = new McpServer({ name: 'mailminder-mcp', version: '0.1.0' })
  registerMailTools(mcpServer, mailClient, { readonly: false })
  const client = new Client({ name: 'integration-client', version: '0.0.0' })
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
  await mcpServer.connect(serverTransport)
  await client.connect(clientTransport)

  const close = async (): Promise<void> => {
    await client.close()
    await mcpServer.close()
    await new Promise<void>((resolve) => httpServer.close(() => resolve()))
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
  return {
    dir,
    store,
    close,
    async call(name, args = {}) {
      const result = (await client.callTool({ name, arguments: args })) as {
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
  }
}

describe('MCP client path against the real app (Phase 1 testing requirement)', () => {
  let world: World

  beforeAll(async () => {
    world = await bootWorld()
    for (const id of ['quote', 'invoice', 'flyer']) {
      world.store.upsertEmail(makeEmail(id) as Parameters<Store['upsertEmail']>[0])
    }
  })

  afterAll(async () => {
    if (world !== undefined) await world.close()
  })

  it('lists seeded mail with the total reported', async () => {
    const { text } = await world.call('list_emails', { limit: 10 })
    expect(text).toContain('3 of 3 message(s):')
    expect(text).toContain('- quote | INBOX')
    expect(text).toContain('from Procurement <prod@example.com>')
  })

  it('reads one message end-to-end', async () => {
    const { text } = await world.call('read_email', { id: 'quote' })
    expect(text).toContain('Subject: subject quote')
    expect(text).toContain('body of quote')

    const missing = await world.call('read_email', { id: 'nope' })
    expect(missing.text).toBe('Message not found.')
  })

  it('categorizes through MCP and lands in the store', async () => {
    const { text } = await world.call('set_email_category', { ids: ['quote', 'invoice'], category: 'work' })
    expect(text).toBe('Categorized 2 message(s).')
    expect(world.store.read('quote')?.category).toBe('work')
    expect(world.store.read('invoice')?.category).toBe('work')
    expect(world.store.read('flyer')?.category).toBeNull()
  })

  it('saves summaries over MCP and surfaces them on subsequent reads', async () => {
    const { text } = await world.call('save_email_summary', {
      entries: [{ id: 'quote', summary: 'RFQ for valves, reply by Friday', highlights: ['three quotes needed'] }],
    })
    expect(text).toBe('Saved 1 summary(ies).')
    const stored = world.store.summaryFor('quote')
    expect(stored).not.toBeNull()
    expect(stored?.summary).toBe('RFQ for valves, reply by Friday')

    const reread = await world.call('read_email', { id: 'quote' })
    expect(reread.text).toContain('Summary: RFQ for valves, reply by Friday')
    expect(reread.text).toContain('Highlights: three quotes needed')
  })

  it('surfaces API auth through the client so bad tokens come back as tool errors', async () => {
    // Server requires its token; the MCP client's configured token is wrong.
    const secured = await bootWorld('top-secret-token', 'not-the-token')
    try {
      const { isError, text } = await secured.call('list_emails')
      expect(isError).toBe(true)
      expect(text).toContain('unauthorized')
    } finally {
      await secured.close()
    }
  })
})