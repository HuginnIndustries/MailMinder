/**
 * MailMinder's model-facing mail tools. Each tool is a thin, validated call
 * into the injected {@link MailBackend}; the model decides what to do, the
 * backend does it. Read-only tools are concurrency-safe so the agent loop may
 * run several per step.
 *
 * @module @mailminder/agent-core/tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type PreToolDecision, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-session'
import { MAIL_CATEGORIES, type MailAction, type MailActionKind, type MailCategory, type MailListItem, type MailStats } from '@mailminder/shared'
import type { MailBackend } from './mail-backend.ts'

const CATEGORY_ENUM = [...MAIL_CATEGORIES]
const ACTION_ENUM: MailActionKind[] = ['read', 'unread', 'archive', 'delete', 'flag', 'unflag', 'move']

/** One line per listing row, formatted for the model. */
function listItemLine(item: MailListItem): string {
  const flags: string[] = []
  if (item.unread) flags.push('unread')
  if (item.flagged) flags.push('flagged')
  if (item.category !== null) flags.push(`category:${item.category}`)
  if (item.summarized) flags.push('summarized')
  const flagText = flags.length > 0 ? ` [${flags.join(', ')}]` : ''
  return `- ${item.id} | ${item.folder} | ${toSeconds(item.receivedAt)} | from ${item.senderName ?? item.sender} <${item.sender}> | "${item.subject}"${flagText} :: ${item.snippet.slice(0, 200)}`
}

/** Row timestamps render to the second: milliseconds are token noise. */
function toSeconds(iso: string): string {
  return iso.replace(/\.\d+Z$/, 'Z')
}

/** Render listing results as one text block. */
function renderItems(items: MailListItem[]): ContentBlock[] {
  if (items.length === 0) return [{ type: 'text', text: 'No messages matched.' }]
  return [{ type: 'text', text: `${items.length} message(s):\n${items.map(listItemLine).join('\n')}` }]
}

/** Truncate a body for the model view. */
function clipBody(text: string, maxChars = 8000): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n[... truncated, ${text.length - maxChars} more characters]` : text
}

/** Render a MailStats snapshot as compact text for the model. */
function statsText(stats: MailStats): string {
  const folders = Object.entries(stats.byFolder)
    .map(([folder, c]) => `${folder} ${c.total} (${c.unread} unread)`)
    .join(', ')
  const categories = Object.entries(stats.byCategory)
    .filter(([, n]) => n > 0)
    .map(([category, n]) => `${category} ${n}`)
    .join(', ')
  const senders = stats.topSenders.slice(0, 5).map(s => `${s.sender} (${s.count})`).join(', ')
  const parts = [
    `${stats.total} message(s), ${stats.unread} unread, ${stats.flagged} flagged.`,
    folders !== '' ? `Folders: ${folders}.` : '',
    (categories !== '' || stats.uncategorized > 0)
      ? `Categories: ${categories}${categories !== '' && stats.uncategorized > 0 ? ', ' : ''}${stats.uncategorized > 0 ? `uncategorized ${stats.uncategorized}` : ''}.`
      : '',
    senders !== '' ? `Top senders: ${senders}.` : '',
  ]
  return parts.filter(p => p !== '').join('\n')
}

/** Build all eight MailMinder tools bound to one backend. */
export function createMailTools(backend: MailBackend) {
  const mailOverview = defineTool({
    name: 'mail_overview',
    description: 'A quick snapshot of the mailbox: message counts, unread totals, and recent activity. Call this first when starting a task.',
    parameters: {},
    output: {
      schema: { type: 'string', description: 'Mailbox overview text.' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute() {
      // The built-in agent is never read-only; the flag line keeps the
      // overview format identical to the MCP surface (which reports its own
      // mode), so a model used on one surface reads the other correctly.
      const overview = await backend.overview()
      return `${overview}\nMode: read-write`
    },
    isConcurrencySafe: () => true,
  })

  const listEmails = defineTool({
    name: 'list_emails',
    description: 'List mailbox messages with optional filters (folder, text query, unread-only, category). Returns compact rows with id, folder, date, sender, subject, and flags.',
    parameters: {
      folder: { type: 'string', description: 'Folder to list, e.g. "INBOX". Defaults to INBOX.' },
      query: { type: 'string', description: 'Optional text filter over subject, sender, and body.' },
      unreadOnly: { type: 'boolean', description: 'Only unread messages.' },
      category: { type: 'string', enum: CATEGORY_ENUM, description: 'Only messages in this category.' },
      limit: { type: 'integer', description: 'Maximum rows to return (default 25, max 100).' },
      offset: { type: 'integer', description: 'Rows to skip for paging.' },
    },
    output: {
      schema: { type: 'array', description: 'Matching message rows.', items: { type: 'json' } },
      render: (_args, value) => renderItems(value as unknown as MailListItem[]),
    },
    async execute(args) {
      const limit = Math.min(Math.max(args.limit ?? 25, 1), 100)
      const rows = await backend.list({
        folder: args.folder,
        query: args.query,
        unreadOnly: args.unreadOnly,
        category: args.category as MailCategory | undefined,
        limit,
        offset: args.offset,
      })
      return rows as unknown as JsonValue[]
    },
    isConcurrencySafe: () => true,
  })

  const searchEmails = defineTool({
    name: 'search_emails',
    description: 'Full-text search over subject, sender, and body across all folders.',
    parameters: {
      query: { type: 'string', required: true, description: 'Search text.' },
      limit: { type: 'integer', description: 'Maximum rows (default 25, max 100).' },
    },
    output: {
      schema: { type: 'array', description: 'Matching message rows.', items: { type: 'json' } },
      render: (_args, value) => renderItems(value as unknown as MailListItem[]),
    },
    async execute(args) {
      const limit = Math.min(Math.max(args.limit ?? 25, 1), 100)
      const rows = await backend.search(args.query, limit)
      return rows as unknown as JsonValue[]
    },
    isConcurrencySafe: () => true,
  })

  const getMailStats = defineTool({
    name: 'get_mail_stats',
    description: 'Analytics snapshot of the mailbox: totals, per-folder and per-category counts, top senders, and recent activity. Use for "how busy is my mailbox" style questions.',
    parameters: {
      days: { type: 'integer', description: 'Window in days (default 30, max 365).' },
    },
    output: {
      schema: { type: 'string', description: 'Mailbox analytics snapshot text.' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args) {
      const days = Math.min(Math.max(args.days ?? 30, 1), 365)
      const stats = await backend.stats(days)
      return statsText(stats)
    },
    isConcurrencySafe: () => true,
  })

  const readEmail = defineTool({
    name: 'read_email',
    description: 'Read one full email by id: headers, body text (truncated), and attachment list.',
    parameters: {
      id: { type: 'string', required: true, description: 'Message id from a listing or search result.' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          found: { type: 'boolean' },
          id: { type: 'string' },
          subject: { type: 'string' },
          sender: { type: 'string' },
          receivedAt: { type: 'string' },
          body: { type: 'string' },
          attachments: { type: 'array', items: { type: 'json' } },
        },
        additionalProperties: false,
      },
      render: (_args, value) => {
        const v = value as { found: boolean; subject?: string; sender?: string; receivedAt?: string; body?: string; attachments?: Array<{ filename: string }> }
        if (!v.found) return [{ type: 'text', text: 'Message not found.' }]
        const attachments = v.attachments ?? []
        const att = attachments.length > 0 ? `\nAttachments: ${attachments.map(a => a.filename).join(', ')}` : ''
        return [{ type: 'text', text: `From: ${v.sender}\nDate: ${v.receivedAt}\nSubject: ${v.subject}\n\n${clipBody(v.body ?? '')}${att}` }]
      },
    },
    async execute(args) {
      const email = await backend.read(args.id)
      if (email === null) return { found: false }
      return {
        found: true,
        id: email.id,
        subject: email.subject,
        sender: email.senderName !== null ? `${email.senderName} <${email.sender}>` : email.sender,
        receivedAt: email.receivedAt,
        body: email.bodyText,
        attachments: email.attachments as unknown as JsonValue[],
      }
    },
    isConcurrencySafe: () => true,
  })

  const setEmailCategory = defineTool({
    name: 'set_email_category',
    description: 'Assign a category to one or more messages. Categories: personal, work, finance, newsletters, receipts, promotions, social, other. Read a message before categorizing it: list snippets rarely carry enough evidence to classify correctly.',
    parameters: {
      ids: { type: 'array', required: true, description: 'Message ids to categorize.', items: { type: 'string' } },
      category: { type: 'string', required: true, enum: CATEGORY_ENUM, description: 'The category to assign.' },
    },
    output: {
      schema: { type: 'object', properties: { updated: { type: 'integer' } }, additionalProperties: false },
      render: (_args, value) => [{ type: 'text', text: `Categorized ${(value as { updated: number }).updated} message(s).` }],
    },
    async execute(args) {
      return await backend.setCategory(args.ids, args.category as MailCategory)
    },
  })

  const saveEmailSummary = defineTool({
    name: 'save_email_summary',
    description: 'Persist AI-written summaries for one or more messages so they appear in the mail view. You write the summary text; this tool only stores it.',
    parameters: {
      entries: {
        type: 'array',
        required: true,
        description: 'Summaries to save.',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', required: true },
            summary: { type: 'string', required: true },
            highlights: { type: 'array', items: { type: 'string' } },
          },
          additionalProperties: false,
        },
      },
    },
    output: {
      schema: { type: 'object', properties: { saved: { type: 'integer' } }, additionalProperties: false },
      render: (_args, value) => [{ type: 'text', text: `Saved ${(value as { saved: number }).saved} summary(ies).` }],
    },
    async execute(args) {
      const saved = await backend.saveSummaries(args.entries.map(e => ({
        id: e.id,
        summary: e.summary,
        highlights: e.highlights ?? [],
      })))
      return { saved: saved.length }
    },
  })

  const applyEmailActions = defineTool({
    name: 'apply_email_actions',
    description: 'Apply state changes to messages in batches: read, unread, archive, delete, flag, unflag, or move to a folder. Delete is a soft delete: it moves the message to the local Trash folder (recoverable via move), never a hard removal. Delete requires an explicit user request. Destructive actions (delete, move) trigger a one-shot approval prompt: the user is asked before the batch runs, and a denial means the whole call is refused. Archive and delete also mark the messages as read.',
    parameters: {
      actions: {
        type: 'array',
        required: true,
        description: 'Batched actions to apply.',
        items: {
          type: 'object',
          properties: {
            ids: { type: 'array', required: true, items: { type: 'string' } },
            action: { type: 'string', required: true, enum: ACTION_ENUM },
            folder: { type: 'string', description: 'Destination folder, required for move.' },
          },
          additionalProperties: false,
        },
      },
    },
    output: {
      schema: {
        type: 'array',
        description: 'Per-message results.',
        items: { type: 'json' },
      },
      render: (_args, value) => {
        const results = value as Array<{ id: string; applied: boolean; error?: string }>
        const failed = results.filter(r => !r.applied)
        const ok = results.length - failed.length
        const text = failed.length === 0
          ? `Applied ${ok} action(s).`
          : `Applied ${ok} action(s); ${failed.length} failed: ${failed.map(f => `${f.id}: ${f.error ?? 'unknown error'}`).join('; ')}`
        return [{ type: 'text', text }]
      },
    },
    async execute(args) {
      const actions: MailAction[] = args.actions.map(a => ({
        ids: a.ids,
        action: a.action as MailActionKind,
        ...(a.folder !== undefined ? { folder: a.folder } : {}),
      }))
      const results = await backend.applyActions(actions)
      return results as unknown as JsonValue[]
    },
  })

  return [mailOverview, listEmails, searchEmails, getMailStats, readEmail, setEmailCategory, saveEmailSummary, applyEmailActions]
}

/**
 * The mail actions that mutate a message's location or existence. These are
 * the ones the user-approval seam gates: everything else (read, unread, flag,
 * unflag, archive) is a low-risk flag flip that stays ungated.
 */
const GATED_ACTIONS: ReadonlySet<MailActionKind> = new Set(['delete', 'move'])

/**
 * Inspect one pending `apply_email_actions` call and return an `ask` decision
 * when the batch contains a gated (destructive) action, else `null` to let
 * the call proceed. Reads only the parsed call arguments; it never touches
 * the backend.
 *
 * The decision's `reason` is what the approval prompt shows the user, so it
 * names the gated actions and the message count — a prompt-injected batch
 * cannot hide what it is asking permission to do.
 */
function destructiveActionDecision(exec: ToolExecution): PreToolDecision | null {
  if (exec.name !== 'apply_email_actions') return null
  const args = exec.arguments as { actions?: Array<{ action?: string; ids?: unknown[] }> } | null
  const actions = Array.isArray(args?.actions) ? args.actions : []
  const gated = actions.filter(a => typeof a?.action === 'string' && GATED_ACTIONS.has(a.action as MailActionKind))
  if (gated.length === 0) return null
  const messageCount = gated.reduce((n, a) => n + (Array.isArray(a.ids) ? a.ids.length : 0), 0)
  const kinds = [...new Set(gated.map(a => a.action as string))].sort().join(', ')
  return {
    kind: 'ask',
    reason: `Apply destructive mail action(s) [${kinds}] to ${messageCount} message(s)`,
  }
}

/** Cordis plugin that registers the MailMinder mail tools once the tool runtime is up. */
export const mailToolsPlugin = {
  name: 'mailminder-mail-tools',
  inject: ['tools'] as const,
  apply(ctx: Context, config: { backend: MailBackend }): void {
    for (const tool of createMailTools(config.backend)) {
      ctx.tools.register(tool)
    }
    // Destructive mail actions (delete, move) are gated through the
    // user-approval seam: the gate returns `ask`, which the tool runtime
    // resolves via `ctx.get('approval')`. With no approval answerer composed
    // the ask fails closed and the call is denied before it reaches the
    // backend (the prompt-injection backstop for destructive actions).
    ctx.on('tools/pre-execute', (exec, next) => {
      const decision = destructiveActionDecision(exec)
      return decision === null ? next() : Promise.resolve(decision)
    })
  },
}
