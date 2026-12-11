/**
 * Presentation helpers shared by the app pages: byte sizes, relative dates,
 * and per-category badge tones.
 *
 * @module @/lib/format
 */

import { format, formatDistanceToNow, parseISO } from 'date-fns'
import type { MailCategory } from '@mailminder/shared'

/** Human-readable byte size, e.g. "1.4 MB". */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  const value = bytes / 1024 ** i
  const text = i === 0 || value >= 100 ? String(Math.round(value)) : value.toFixed(1)
  return `${text} ${units[i]}`
}

/** "3 minutes ago" for an ISO timestamp; raw value if unparseable. */
export function timeAgo(iso: string): string {
  try {
    return formatDistanceToNow(parseISO(iso), { addSuffix: true })
  } catch {
    return iso
  }
}

/** "Jun 4, 2025 14:03" for an ISO timestamp; raw value if unparseable. */
export function formatDate(iso: string): string {
  try {
    return format(parseISO(iso), 'MMM d, yyyy HH:mm')
  } catch {
    return iso
  }
}

/** "Jun 4" axis label for a date string; raw value if unparseable. */
export function shortDate(value: string): string {
  try {
    return format(parseISO(value), 'MMM d')
  } catch {
    return value
  }
}

/** Capitalize for display ("newsletters" → "Newsletters"). */
export function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

/** Soft badge tint per category — reads in both light and dark mode. */
export const CATEGORY_BADGE_CLASS: Record<MailCategory, string> = {
  personal: 'border-sky-500/30 bg-sky-500/15 text-sky-700 dark:text-sky-300',
  work: 'border-indigo-500/30 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300',
  finance: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  newsletters: 'border-amber-500/30 bg-amber-500/15 text-amber-700 dark:text-amber-300',
  receipts: 'border-teal-500/30 bg-teal-500/15 text-teal-700 dark:text-teal-300',
  promotions: 'border-pink-500/30 bg-pink-500/15 text-pink-700 dark:text-pink-300',
  social: 'border-violet-500/30 bg-violet-500/15 text-violet-700 dark:text-violet-300',
  other: 'border-border bg-muted text-muted-foreground',
}
