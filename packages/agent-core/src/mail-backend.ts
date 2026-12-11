/**
 * The mail backend the agent tools operate on. The server package implements
 * it against the local SQLite store; tests substitute a fake. Keeping the
 * interface here means the agent core never touches storage directly.
 *
 * @module @mailminder/agent-core/mail-backend
 */

import type {
  MailAction,
  MailActionResultEntry,
  MailCategory,
  MailEmail,
  MailListItem,
  MailListOptions,
  MailStats,
  MailSummary,
} from '@mailminder/shared'

/** One summary entry as accepted by {@link MailBackend.saveSummaries}. */
export type MailSummaryInput = { id: string; summary: string; highlights: string[] }

/** Data operations available to the model-facing mail tools. */
export interface MailBackend {
  /** List mailbox rows with filters. */
  list(options?: MailListOptions): Promise<MailListItem[]>
  /** Read one full email by id. */
  read(id: string): Promise<MailEmail | null>
  /** Full-text search over subject, sender, and body. */
  search(query: string, limit?: number): Promise<MailListItem[]>
  /** Assign a category to one or more emails. */
  setCategory(ids: readonly string[], category: MailCategory): Promise<{ updated: number }>
  /** Persist an AI summary for one or more emails. */
  saveSummaries(entries: readonly MailSummaryInput[]): Promise<MailSummary[]>
  /** Apply batched state actions (read/archive/delete/…). */
  applyActions(actions: readonly MailAction[]): Promise<MailActionResultEntry[]>
  /** Analytics snapshot for the dashboard. */
  stats(days?: number): Promise<MailStats>
  /** Live mailbox state line for the system prompt, e.g. "128 messages, 23 unread". */
  overview(): Promise<string>
}
