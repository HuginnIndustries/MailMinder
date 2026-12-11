/**
 * MailMinder mail data contracts, shared by the server (producer), the agent
 * tools (consumer), and the web client (renderer).
 *
 * @module @mailminder/shared/mail
 */

import { z } from 'zod'

/** The category taxonomy the agent may assign. */
export const MAIL_CATEGORIES = [
  'personal',
  'work',
  'finance',
  'newsletters',
  'receipts',
  'promotions',
  'social',
  'other',
] as const

export type MailCategory = (typeof MAIL_CATEGORIES)[number]

export const mailCategorySchema = z.enum(MAIL_CATEGORIES)

/** One row of a mailbox listing. */
export interface MailListItem {
  id: string
  folder: string
  subject: string
  sender: string
  senderName: string | null
  snippet: string
  receivedAt: string
  unread: boolean
  flagged: boolean
  category: MailCategory | null
  summarized: boolean
}

export const mailListItemSchema: z.ZodType<MailListItem> = z.object({
  id: z.string().min(1),
  folder: z.string().min(1),
  subject: z.string(),
  sender: z.string(),
  senderName: z.string().nullable(),
  snippet: z.string(),
  receivedAt: z.string(),
  unread: z.boolean(),
  flagged: z.boolean(),
  category: mailCategorySchema.nullable(),
  summarized: z.boolean(),
})

/** One full email. */
export interface MailEmail extends MailListItem {
  to: string
  cc: string
  bodyText: string
  bodyHtml: string | null
  attachments: MailAttachment[]
}

export interface MailAttachment {
  filename: string
  size: number
  contentType: string
}

export const mailEmailSchema: z.ZodType<MailEmail> = z.object({
  id: z.string().min(1),
  folder: z.string().min(1),
  subject: z.string(),
  sender: z.string(),
  senderName: z.string().nullable(),
  snippet: z.string(),
  receivedAt: z.string(),
  unread: z.boolean(),
  flagged: z.boolean(),
  category: mailCategorySchema.nullable(),
  summarized: z.boolean(),
  to: z.string(),
  cc: z.string(),
  bodyText: z.string(),
  bodyHtml: z.string().nullable(),
  attachments: z.array(z.object({
    filename: z.string(),
    size: z.number().int().min(0),
    contentType: z.string(),
  })),
})

/** Inbox listing options. */
export interface MailListOptions {
  folder?: string
  query?: string
  unreadOnly?: boolean
  category?: MailCategory
  limit?: number
  offset?: number
}

/** An AI-written summary persisted for one email. */
export interface MailSummary {
  id: string
  summary: string
  highlights: string[]
  updatedAt: string
}

/** Email state changes the agent may apply, in batches. */
export type MailActionKind = 'read' | 'unread' | 'archive' | 'delete' | 'flag' | 'unflag' | 'move'

export const mailActionKindSchema = z.enum(['read', 'unread', 'archive', 'delete', 'flag', 'unflag', 'move'])

export interface MailAction {
  ids: string[]
  action: MailActionKind
  /** Destination folder for `move`. */
  folder?: string
}

/** One batch result entry. */
export interface MailActionResultEntry {
  id: string
  applied: boolean
  error?: string
}

/**
 * The sentinel the server returns for masked secrets (IMAP password, LLM API
 * key) in `GET /api/settings`. Clients must prefill secret fields empty and
 * send a value only when the user typed a new one; the server also ignores an
 * incoming value equal to this sentinel (defense-in-depth).
 */
export const SETTINGS_SECRET_MASK = '••••'

/** Analytics snapshot for the dashboard. */
export interface MailStats {
  total: number
  unread: number
  flagged: number
  byFolder: Record<string, { total: number; unread: number }>
  byCategory: Record<MailCategory, number>
  uncategorized: number
  topSenders: Array<{ sender: string; count: number }>
  /** Daily message counts for the last `days` days, oldest first. */
  daily: Array<{ date: string; count: number }>
  /** AI summaries saved over the last `days` days. */
  summariesPerDay: Array<{ date: string; count: number }>
}
