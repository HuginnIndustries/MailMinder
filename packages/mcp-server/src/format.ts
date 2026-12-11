/**
 * Compact, model-friendly text renderings of API payloads for MCP tool
 * results. Mirrors the formatting philosophy of the agent's mail tools
 * (one line per message row, clipped bodies, folded statistics) without
 * importing @mailminder/agent-core — this package is a thin HTTP client only.
 *
 * @module @mailminder/mcp-server/format
 */

import type { MailListItem, MailStats } from '@mailminder/shared'

/** Body text is clipped to this length in `read_email` (spec). */
export const READ_BODY_MAX_CHARS = 8000

/** Flags column for one listing row, e.g. " [unread, category:work]". */
function flagsText(item: MailListItem): string {
  const flags: string[] = []
  if (item.unread) flags.push('unread')
  if (item.flagged) flags.push('flagged')
  if (item.category !== null) flags.push(`category:${item.category}`)
  if (item.summarized) flags.push('summarized')
  return flags.length > 0 ? ` [${flags.join(', ')}]` : ''
}

/** One line per listing row: id | folder | date | from | subject | flags :: snippet. */
export function listItemLine(item: MailListItem): string {
  const name = item.senderName ?? item.sender
  return `- ${item.id} | ${item.folder} | ${toSeconds(item.receivedAt)} | from ${name} <${item.sender}> | "${item.subject}"${flagsText(item)} :: ${item.snippet.slice(0, 200)}`
}

/** Row timestamps render to the second: milliseconds are token noise. */
function toSeconds(iso: string): string {
  return iso.replace(/\.\d+Z$/, 'Z')
}

/**
 * Render a listing page as one text block, reporting the total so the model
 * can paginate (items are just one page of it).
 */
export function renderListPage(page: { items: MailListItem[]; total: number }): string {
  if (page.items.length === 0) return `0 message(s) matched (total ${page.total}).`
  return `${page.items.length} of ${page.total} message(s):\n${page.items.map(listItemLine).join('\n')}`
}

/** Truncate a body for the model view. */
export function clipBody(text: string, maxChars = READ_BODY_MAX_CHARS): string {
  return text.length > maxChars
    ? `${text.slice(0, maxChars)}\n[... truncated, ${text.length - maxChars} more characters]`
    : text
}

/** Render a stored summary block, if one is present. */
export function summaryText(summary: { summary: string; highlights: string[] } | null): string {
  if (summary === null) return ''
  const highlights = summary.highlights.length > 0 ? `\nHighlights: ${summary.highlights.join(' | ')}` : ''
  return `\nSummary: ${summary.summary}${highlights}`
}

/** Render a MailStats snapshot as compact text (mirrors agent-core statsText). */
export function statsText(stats: MailStats): string {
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

/** Render a sync outcome: per-folder fetched/stored/failures. */
export function syncText(outcome: {
  folders: Array<{ folder: string; fetched: number; stored: number; parseFailures: number; error: string | null }>
  newMessages: number
  durationMs: number
}): string {
  const lines = outcome.folders.map(f => {
    const base = `- ${f.folder}: fetched ${f.fetched}, stored ${f.stored}, parseFailures ${f.parseFailures}`
    return f.error === null ? base : `${base} (error: ${f.error})`
  })
  return [`Synced ${outcome.newMessages} new message(s) in ${outcome.durationMs} ms:`, ...lines].join('\n')
}