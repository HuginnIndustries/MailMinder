/**
 * Unit tests for the model-facing tool surface of {@link createMailTools}:
 * description contracts (read-marking, read-first guidance) and rendering
 * behavior. spine.spec covers the full agent loop; this file pins the
 * per-tool contract without a stub LLM.
 */
import { describe, expect, it, vi } from 'vitest'
import type { MailAction, MailCategory, MailListOptions, MailStats } from '@mailminder/shared'
import type { MailBackend } from '../src/mail-backend.ts'
import { createMailTools } from '../src/tools.ts'

/** A MailBackend stub whose methods can be overridden per test. */
function fakeBackend(overrides: Partial<MailBackend> = {}): MailBackend {
  return {
    list: vi.fn(async (_options?: MailListOptions) => []),
    read: vi.fn(async (_id: string) => null),
    search: vi.fn(async (_query: string, _limit?: number) => []),
    setCategory: vi.fn(async (_ids: readonly string[], _category: MailCategory) => ({ updated: 0 })),
    saveSummaries: vi.fn(async (_entries: readonly { id: string; summary: string; highlights: string[] }[]) => []),
    applyActions: vi.fn(async (_actions: readonly MailAction[]) => []),
    stats: vi.fn(async (_days?: number) => null as unknown as MailStats),
    overview: vi.fn(async () => '12 message(s), 3 unread, folders: INBOX.'),
    ...overrides,
  }
}

function tool(name: string) {
  const found = createMailTools(fakeBackend()).find(t => t.name === name)
  if (found === undefined) throw new Error(`tool ${name} not found`)
  return found
}

describe('mail tool descriptions (model-facing contract)', () => {
  it('apply_email_actions documents that archive and delete mark messages as read', () => {
    expect(tool('apply_email_actions').description).toContain('Archive and delete also mark the messages as read.')
  })

  it('set_email_category recommends reading messages before categorizing', () => {
    expect(tool('set_email_category').description).toContain('Read a message before categorizing it: list snippets rarely carry enough evidence to classify correctly.')
  })
})

describe('mail_overview mode flag', () => {
  it('reports read-write (the built-in agent is never read-only)', async () => {
    const value = await tool('mail_overview').execute({}, {} as never)
    expect(String(value)).toContain('12 message(s), 3 unread, folders: INBOX.')
    expect(String(value)).toContain('Mode: read-write')
  })
})

describe('list row rendering', () => {
  it('renders timestamps to the second (milliseconds dropped)', () => {
    const list = tool('list_emails')
    const item = {
      id: 'e1',
      folder: 'INBOX',
      subject: 'Invoice',
      sender: 'a@example.com',
      senderName: 'Alice',
      snippet: 'total due $50',
      receivedAt: '2026-01-15T10:00:00.365Z',
      unread: true,
      flagged: false,
      category: 'finance' as const,
      summarized: false,
    }
    const blocks = list.output.render({}, [item] as never)
    const text = (blocks[0] as { type: string; text: string }).text
    expect(text).toContain('| 2026-01-15T10:00:00Z |')
    expect(text).not.toContain('.365')
  })
})
