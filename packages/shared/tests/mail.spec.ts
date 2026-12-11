/**
 * Contract tests for the shared mail schemas: the zod shapes must accept
 * well-formed values and reject malformed ones, and the category taxonomy is
 * the single source of truth for the agent's tooling.
 */

import { describe, expect, it } from 'vitest'
import {
  MAIL_CATEGORIES,
  mailActionKindSchema,
  mailCategorySchema,
  mailEmailSchema,
  mailListItemSchema,
  type MailEmail,
} from '../src/index.ts'

const baseItem = {
  id: 'e_1',
  folder: 'INBOX',
  subject: 'Hi',
  sender: 'a@example.com',
  senderName: null,
  snippet: 'hi',
  receivedAt: '2025-10-01T00:00:00.000Z',
  unread: true,
  flagged: false,
  category: null,
  summarized: false,
}

const baseEmail: MailEmail = {
  ...baseItem,
  to: 'you@localhost',
  cc: '',
  bodyText: 'hello',
  bodyHtml: null,
  attachments: [],
}

describe('shared mail contracts', () => {
  it('accepts a well-formed list item and email', () => {
    expect(mailListItemSchema.parse(baseItem)).toEqual(baseItem)
    expect(mailEmailSchema.parse(baseEmail)).toEqual(baseEmail)
  })

  it('rejects a list item with an unknown category', () => {
    expect(() => mailListItemSchema.parse({ ...baseItem, category: 'hobby' })).toThrow()
  })

  it('rejects an email missing its body', () => {
    const { bodyText, ...rest } = baseEmail
    expect(() => mailEmailSchema.parse(rest as unknown as MailEmail)).toThrow()
  })

  it('rejects a negative attachment size', () => {
    expect(() =>
      mailEmailSchema.parse({ ...baseEmail, attachments: [{ filename: 'a', size: -1, contentType: 'text/plain' }] }),
    ).toThrow()
  })

  it('exposes the full category taxonomy', () => {
    expect(MAIL_CATEGORIES).toHaveLength(8)
    expect(mailCategorySchema.parse('work')).toBe('work')
    expect(() => mailCategorySchema.parse('none')).toThrow()
  })

  it('accepts every action kind and rejects unknown verbs', () => {
    for (const kind of ['read', 'unread', 'archive', 'delete', 'flag', 'unflag', 'move'] as const) {
      expect(mailActionKindSchema.parse(kind)).toBe(kind)
    }
    expect(() => mailActionKindSchema.parse('purge')).toThrow()
  })
})
