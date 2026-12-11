/**
 * The {@link MailBackend} implementation for the server: wraps the local
 * SQLite {@link Store} and, when IMAP is configured, mirrors state actions
 * back to the mailbox (best-effort — a sync failure never fails the local
 * operation).
 *
 * @module @mailminder/server/backend
 */

import type { MailBackend } from '@mailminder/agent-core'
import type { Store } from './store.ts'
import type { ImapActions } from './imap.ts'

/**
 * Create the agent-facing backend over a store.
 * @param store - the local SQLite store.
 * @param imap - optional live mailbox connection for mirroring actions.
 */
export function createMailBackend(store: Store, imap?: ImapActions): MailBackend {
  return {
    async list(options) {
      return store.list(options)
    },
    async read(id) {
      return store.read(id)
    },
    async search(query, limit) {
      return store.search(query, limit)
    },
    async setCategory(ids, category) {
      return { updated: store.setCategory(ids, category) }
    },
    async saveSummaries(entries) {
      return store.saveSummaries(entries)
    },
    async applyActions(actions) {
      // Resolve the mirror targets (UID + folder) *before* the local state
      // change lands: a local delete moves the row to Trash and a local move
      // changes its folder, so a post-apply lookup would target the wrong
      // mailbox (or drop the row entirely).
      const targets = store.targetsFor([...new Set(actions.flatMap(a => a.ids))])
      const results = store.applyActions(actions)
      if (imap !== undefined) {
        await imap.mirrorActions(actions, targets).catch(() => {
          // Best-effort: local state is authoritative; the next sync repairs drift.
        })
      }
      return results
    },
    async stats(days) {
      return store.stats(days)
    },
    async overview() {
      return store.overview()
    },
  }
}
