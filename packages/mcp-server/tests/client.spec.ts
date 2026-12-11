/**
 * Unit tests for the HTTP client against a mocked fetch: header contract
 * (attribution + bearer), happy-path decoding, error surfacing, and the
 * 404→null mapping for readEmail.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, MailMinderClient } from '../src/client.ts'
import type { MailListItem } from '@mailminder/shared'

function jsonResponse(body: unknown, status = 200, statusText = ''): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText: statusText === '' ? String(status) : statusText,
    headers: { 'content-type': 'application/json' },
  })
}

function listItem(id: string): MailListItem {
  return {
    id,
    folder: 'INBOX',
    subject: `subject ${id}`,
    sender: 'a@example.com',
    senderName: null,
    snippet: 'snippet',
    receivedAt: '2026-01-01T00:00:00Z',
    unread: true,
    flagged: false,
    category: null,
    summarized: false,
  }
}

type Call = { url: string; init: RequestInit }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('MailMinderClient', () => {
  it('sends the attribution header on every request and no Authorization when token is empty', async () => {
    let captured: RequestInit | undefined
    const fake = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      captured = init
      return jsonResponse({ items: [], total: 0 })
    })
    const client = new MailMinderClient({ baseUrl: 'http://127.0.0.1:8787', fetch: fake as unknown as typeof fetch })
    const page = await client.list({ limit: 2 })
    expect(page).toEqual({ items: [], total: 0 })
    expect(captured?.headers).toMatchObject({ 'X-MailMinder-Client': 'mcp' })
    expect((captured?.headers as Record<string, string>).authorization).toBeUndefined()
    expect(fake.mock.calls[0]?.[0]).toBe('http://127.0.0.1:8787/api/mailbox?limit=2')
  })

  it('sends Authorization: Bearer and a JSON body for mutations', async () => {
    let headers: Record<string, string> | undefined
    let body: string | undefined
    const fake = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      headers = init?.headers as Record<string, string>
      body = String(init?.body)
      return jsonResponse({ updated: 2 })
    })
    const client = new MailMinderClient({ baseUrl: 'http://127.0.0.1:8787', token: 'tok_123', fetch: fake as unknown as typeof fetch })
    const updated = await client.setCategory(['a', 'b'], 'work')
    expect(updated).toEqual({ updated: 2 })
    expect(headers?.authorization).toBe('Bearer tok_123')
    expect(headers?.['X-MailMinder-Client']).toBe('mcp')
    expect(headers?.['content-type']).toBe('application/json')
    expect(JSON.parse(body ?? '')).toEqual({ ids: ['a', 'b'], category: 'work' })
  })

  it('surfaces the server error message with the status', async () => {
    const fake = vi.fn(async () => jsonResponse({ error: 'IMAP is not configured' }, 409))
    const client = new MailMinderClient({ baseUrl: 'http://localhost:1', fetch: fake as unknown as typeof fetch })
    const thrown = await client.syncMailbox().then(() => null, (e: unknown) => e)
    expect(thrown).toBeInstanceOf(ApiError)
    expect((thrown as ApiError).message).toBe('IMAP is not configured')
    expect((thrown as ApiError).status).toBe(409)
  })

  it('falls back to the status line when the error body is not JSON', async () => {
    const fake = vi.fn(async () => new Response('boom', { status: 502, statusText: 'Bad Gateway' }))
    const client = new MailMinderClient({ baseUrl: 'http://localhost:1', fetch: fake as unknown as typeof fetch })
    await expect(client.syncMailbox()).rejects.toMatchObject({ status: 502, message: '502 Bad Gateway' })
  })

  it('maps 404 on read to null instead of a throw', async () => {
    const fake = vi.fn(async () => jsonResponse({ error: 'message not found' }, 404))
    const client = new MailMinderClient({ baseUrl: 'http://localhost:1', fetch: fake as unknown as typeof fetch })
    expect(await client.readEmail('missing')).toBeNull()
  })

  it('search uses the mailbox q alias and returns page + total', async () => {
    const fake = vi.fn(async (_url: string | URL | Request) => jsonResponse({ items: [listItem('x')], total: 1 }))
    const client = new MailMinderClient({ baseUrl: 'http://localhost:1', fetch: fake as unknown as typeof fetch })
    const page = await client.search('invoice', 5)
    expect(page.total).toBe(1)
    expect(fake.mock.calls[0]?.[0]).toBe('http://localhost:1/api/mailbox?q=invoice&limit=5')
  })

  it('saves summaries through the new route and unwraps { saved }', async () => {
    const fake = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(String(init?.body)).toBe(JSON.stringify({ entries: [{ id: 'a', summary: 's', highlights: ['h'] }] }))
      return jsonResponse({ saved: 1 })
    })
    const client = new MailMinderClient({ baseUrl: 'http://localhost:1', fetch: fake as unknown as typeof fetch })
    expect(await client.saveSummaries([{ id: 'a', summary: 's', highlights: ['h'] }])).toEqual({ saved: 1 })
  })
})