/**
 * The MailMinder MCP tools. Each tool validates its input with a zod schema
 * (the SDK validates before the handler runs) and returns one text block —
 * compact, model-friendly, same philosophy as the agent's mail tools.
 *
 * Read-only tools annotate `readOnlyHint: true`; `apply_email_actions`
 * annotates `destructiveHint: true` because the HTTP path applies actions
 * directly (the Phase 0 approval flow lives in the agent path, not here —
 * MCP clients own human confirmation for tool calls).
 *
 * Settings are never exposed: they hold secrets, and this surface is
 * reachable by any model the user wires up.
 *
 * @module @mailminder/mcp-server/tools
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod/v4'
import { MAIL_CATEGORIES } from '@mailminder/shared'
import type { MailCategory } from '@mailminder/shared'
import type { MailMinderClient } from './client.ts'
import { clipBody, renderListPage, statsText, summaryText, syncText } from './format.ts'

/** The MCP tool names that mutate mailbox state; absent in read-only mode. */
export const MUTATING_TOOLS = [
  'set_email_category',
  'save_email_summary',
  'apply_email_actions',
  'sync_mailbox',
] as const

const CATEGORY_ENUM = [...MAIL_CATEGORIES] as [MailCategory, ...MailCategory[]]
const ACTION_ENUM = ['read', 'unread', 'archive', 'delete', 'flag', 'unflag', 'move'] as const

/** One text block with a trailing newline stripped for compactness. */
function text(result: string): { content: [{ type: 'text'; text: string }]; isError?: boolean } {
  return { content: [{ type: 'text', text: result.replace(/\n$/, '') }] }
}

/** Options for registering the MailMinder tools on one MCP server. */
export interface RegisterMailToolsOptions {
  /** When true, mutating tools are never registered (absent, not stubbed). */
  readonly?: boolean
}

/**
 * Register the MailMinder tools on one MCP server. In read-only mode the
 * four mutating tools are simply not registered — a tool that exists but
 * always fails is worse than an absent one.
 */
export function registerMailTools(
  server: McpServer,
  client: MailMinderClient,
  options: RegisterMailToolsOptions = {},
): void {
  const readOnly = options.readonly === true

  server.registerTool(
    'mail_overview',
    {
      title: 'MailMinder overview',
      description: 'A quick snapshot of the mailbox: message counts, unread totals, IMAP and LLM status. Call this first when starting a task.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const overview = await client.overview()
      const imap = overview.imap.connected
        ? 'connected'
        : overview.imap.configured ? 'configured but not connected' : 'not configured'
      // Mode is this process's own access level, not mailbox state: a
      // read-only client sees exactly the read tools and should plan around
      // it rather than discover the mode via a failed mutation call.
      return text(`${overview.mailbox}\nIMAP: ${imap}\nLLM: ${overview.llm.provider}/${overview.llm.model}\nMode: ${readOnly ? 'read-only' : 'read-write'}`)
    },
  )

  server.registerTool(
    'list_emails',
    {
      title: 'List mailbox',
      description: 'List mailbox messages with optional filters (folder, text query, unread-only, category). Returns compact rows with id, folder, date, sender, subject, and flags; reports the total so you can paginate.',
      inputSchema: {
        folder: z.string().optional(),
        query: z.string().optional(),
        unreadOnly: z.boolean().optional(),
        category: z.enum(CATEGORY_ENUM).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      const page = await client.list({
        folder: args.folder,
        query: args.query,
        unreadOnly: args.unreadOnly,
        category: args.category,
        limit: args.limit ?? 25,
        offset: args.offset,
      })
      return text(renderListPage(page))
    },
  )

  server.registerTool(
    'search_emails',
    {
      title: 'Search mailbox',
      description: 'Full-text search over subject, sender, and body across all folders. Thin alias of the mailbox listing with a query and a limit.',
      inputSchema: {
        query: z.string().min(1),
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      const page = await client.search(args.query, args.limit ?? 25)
      return text(renderListPage(page))
    },
  )

  server.registerTool(
    'read_email',
    {
      title: 'Read email',
      description: 'Read one full email by id: headers, body text (clipped to 8,000 characters), attachment names, and the saved AI summary when present.',
      inputSchema: {
        id: z.string().min(1),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      const found = await client.readEmail(args.id)
      if (found === null) return text('Message not found.')
      const { email, summary } = found
      const sender = email.senderName !== null ? `${email.senderName} <${email.sender}>` : email.sender
      const to = email.to !== '' ? `\nTo: ${email.to}` : ''
      const cc = email.cc !== '' ? `\nCc: ${email.cc}` : ''
      const attachments = email.attachments.length > 0
        ? `\nAttachments: ${email.attachments.map(a => a.filename).join(', ')}`
        : ''
      return text(
        `From: ${sender}${to}${cc}\nDate: ${email.receivedAt}\nSubject: ${email.subject}\n${summaryText(summary)}\n\n${clipBody(email.bodyText)}${attachments}`,
      )
    },
  )

  server.registerTool(
    'get_mail_stats',
    {
      title: 'Mail statistics',
      description: 'Analytics snapshot of the mailbox: totals, per-folder and per-category counts, top senders, and recent activity. Use for "how busy is my mailbox" style questions.',
      inputSchema: {
        days: z.number().int().min(1).max(365).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      const stats = await client.stats(args.days ?? 30)
      return text(statsText(stats))
    },
  )

  if (!readOnly) {
    server.registerTool(
      'set_email_category',
      {
        title: 'Set email category',
        description: 'Assign a category to one or more messages. Categories: personal, work, finance, newsletters, receipts, promotions, social, other. Read a message before categorizing it: list snippets rarely carry enough evidence to classify correctly.',
        inputSchema: {
          ids: z.array(z.string().min(1)).min(1),
          category: z.enum(CATEGORY_ENUM),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      },
      async (args) => {
        const { updated } = await client.setCategory(args.ids, args.category as MailCategory)
        return text(`Categorized ${updated} message(s).`)
      },
    )

    server.registerTool(
      'save_email_summary',
      {
        title: 'Save email summary',
        description: 'Persist AI-written summaries for one or more messages so they appear in the mail view. You write the summary text; this tool only stores it. summary ≤ 4000 characters, up to 5 highlights of ≤ 500 characters each.',
        inputSchema: {
          entries: z.array(z.object({
            id: z.string().min(1),
            summary: z.string().min(1).max(4000),
            highlights: z.array(z.string().max(500)).max(5).optional(),
          })).min(1),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      },
      async (args) => {
        const { saved } = await client.saveSummaries(args.entries.map(e => ({
          id: e.id,
          summary: e.summary,
          highlights: e.highlights ?? [],
        })))
        return text(`Saved ${saved} summary(ies).`)
      },
    )

    server.registerTool(
      'apply_email_actions',
      {
        title: 'Apply email actions',
        description: 'Apply state changes to messages in batches: read, unread, archive, delete, flag, unflag, or move to a folder. delete moves messages to the local Trash folder (recoverable); move changes folders. The client should confirm destructive batches with the user. Archive and delete also mark the messages as read.',
        inputSchema: {
          actions: z.array(z.object({
            ids: z.array(z.string().min(1)).min(1),
            action: z.enum(['read', 'unread', 'archive', 'delete', 'flag', 'unflag', 'move']),
            folder: z.string().optional(),
          })).min(1),
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      },
      async (args) => {
        const results = await client.applyActions(args.actions.map(a => ({
          ids: a.ids,
          action: a.action,
          ...(a.folder !== undefined ? { folder: a.folder } : {}),
        })))
        const failed = results.filter(r => !r.applied)
        const ok = results.length - failed.length
        return text(failed.length === 0
          ? `Applied ${ok} action(s).`
          : `Applied ${ok} action(s); ${failed.length} failed: ${failed.map(f => `${f.id}: ${f.error ?? 'unknown error'}`).join('; ')}`)
      },
    )

    server.registerTool(
      'sync_mailbox',
      {
        title: 'Sync mailbox',
        description: 'Run one IMAP sync pass now. Returns per-folder fetched/stored/parse-failure counts. Fails when IMAP is not configured.',
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      },
      async () => {
        return text(syncText(await client.syncMailbox()))
      },
    )
  }
}

/** Every tool name this registration can produce, for checks and docs. */
export const ALL_TOOL_NAMES = [
  'mail_overview',
  'list_emails',
  'search_emails',
  'read_email',
  'get_mail_stats',
  ...MUTATING_TOOLS,
] as const