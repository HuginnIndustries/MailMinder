/**
 * The MailMinder local store: a single better-sqlite3 database holding
 * synchronized mail, categories, AI summaries, per-folder sync state, and
 * user settings. All queries are synchronous (SQLite) and wrapped in the
 * async {@link MailBackend} surface by `backend.ts`.
 *
 * Full-text search uses SQLite FTS5 over subject, sender, and body text with
 * external-content sync triggers. A LIKE fallback keeps search working when FTS
 * is *unusable* for a query (index missing, or the FTS statement fails) — a
 * successful FTS query is authoritative even when it matches nothing, so pages
 * and totals always come from the same engine.
 *
 * @module @mailminder/server/store
 */

import Database from 'better-sqlite3'
import type {
  MailAction,
  MailActionResultEntry,
  MailAttachment,
  MailCategory,
  MailEmail,
  MailListItem,
  MailListOptions,
  MailStats,
  MailSummary,
} from '@mailminder/shared'
import { MAIL_CATEGORIES } from '@mailminder/shared'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS emails (
  id TEXT PRIMARY KEY,
  message_id TEXT UNIQUE,
  folder TEXT NOT NULL,
  in_reply_to TEXT,
  subject TEXT NOT NULL DEFAULT '',
  sender TEXT NOT NULL,
  sender_name TEXT,
  recipient TEXT NOT NULL DEFAULT '',
  snippet TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL DEFAULT '',
  body_html TEXT,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  received_at TEXT NOT NULL,
  unread INTEGER NOT NULL DEFAULT 1,
  flagged INTEGER NOT NULL DEFAULT 0,
  category TEXT CHECK (category IS NULL OR category IN ('personal','work','finance','newsletters','receipts','promotions','social','other')),
  uid INTEGER
);
CREATE INDEX IF NOT EXISTS idx_emails_folder_recv ON emails(folder, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_emails_unread ON emails(unread, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_emails_category ON emails(category);
CREATE INDEX IF NOT EXISTS idx_emails_sender ON emails(sender);

CREATE TABLE IF NOT EXISTS summaries (
  email_id TEXT PRIMARY KEY REFERENCES emails(id) ON DELETE CASCADE,
  summary TEXT NOT NULL,
  highlights_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_state (
  folder TEXT PRIMARY KEY,
  last_uid INTEGER NOT NULL DEFAULT 0,
  last_sync_at TEXT
);

-- Where the MAILBOX server last had each message (sync facts only).
-- A message seen in several folders keeps one row per folder; the most
-- recent last_seen_at wins for mirror targeting. The emails.folder column
-- (the visible one) is deliberately NOT updated here: it is local truth.
CREATE TABLE IF NOT EXISTS message_locations (
  email_id TEXT NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
  folder TEXT NOT NULL,
  uid INTEGER NOT NULL,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (email_id, folder)
);
`

/** One stored email row as mapped to the shared {@link MailEmail} type. */
interface EmailRow {
  id: string
  message_id: string | null
  folder: string
  in_reply_to: string | null
  subject: string
  sender: string
  sender_name: string | null
  recipient: string
  snippet: string
  body_text: string
  body_html: string | null
  attachments_json: string
  received_at: string
  unread: number
  flagged: number
  category: string | null
  uid: number | null
}

function parseAttachments(json: string): MailAttachment[] {
  try {
    const value: unknown = JSON.parse(json)
    return Array.isArray(value) ? (value as MailAttachment[]) : []
  } catch {
    return []
  }
}

/** Map a raw row onto the shared list shape (no body/attachments). */
function toListItem(row: EmailRow): MailListItem {
  return {
    id: row.id,
    folder: row.folder,
    subject: row.subject,
    sender: row.sender,
    senderName: row.sender_name,
    snippet: row.snippet,
    receivedAt: row.received_at,
    unread: row.unread === 1,
    flagged: row.flagged === 1,
    category: row.category as MailCategory | null,
    summarized: false,
  }
}

/** The local mail store. Open exactly one instance per process. */
export class Store {
  private db: Database.Database
  private hasFts: boolean

  constructor(dbFile: string) {
    this.db = new Database(dbFile)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.db.exec(SCHEMA)
    this.backfillLocations()
    const ftsExisted = this.ftsTableExists()
    this.hasFts = this.ftsAvailable()
    if (this.hasFts) {
      this.ensureFtsTriggers()
      // The incremental triggers keep the index in sync, so a full rebuild is
      // only needed when the FTS table was just created (fresh database).
      if (!ftsExisted) this.rebuildFtsIndex()
    }
  }

  private ftsTableExists(): boolean {
    const row = this.db
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'emails_fts'`)
      .get()
    return row !== undefined
  }

  private ftsAvailable(): boolean {
    try {
      this.db.exec(
        `CREATE VIRTUAL TABLE IF NOT EXISTS emails_fts USING fts5(
          subject, sender, body_text,
          content='emails', content_rowid='rowid'
        )`,
      )
      return true
    } catch {
      return false
    }
  }

  /** (Re)create the FTS sync triggers. */
  private ensureFtsTriggers(): void {
    this.db.exec(`
      DROP TRIGGER IF EXISTS emails_ai;
      DROP TRIGGER IF EXISTS emails_ad;
      DROP TRIGGER IF EXISTS emails_au;
      CREATE TRIGGER emails_ai AFTER INSERT ON emails BEGIN
        INSERT INTO emails_fts(rowid, subject, sender, body_text)
        VALUES (new.rowid, new.subject, new.sender, new.body_text);
      END;
      CREATE TRIGGER emails_ad AFTER DELETE ON emails BEGIN
        INSERT INTO emails_fts(emails_fts, rowid, subject, sender, body_text)
        VALUES ('delete', old.rowid, old.subject, old.sender, old.body_text);
      END;
      CREATE TRIGGER emails_au AFTER UPDATE ON emails BEGIN
        INSERT INTO emails_fts(emails_fts, rowid, subject, sender, body_text)
        VALUES ('delete', old.rowid, old.subject, old.sender, old.body_text);
        INSERT INTO emails_fts(rowid, subject, sender, body_text)
        VALUES (new.rowid, new.subject, new.sender, new.body_text);
      END;
    `)
  }

  /** Full FTS index backfill (only for a table that was just created). */
  private rebuildFtsIndex(): void {
    this.db.exec(`INSERT INTO emails_fts(emails_fts) VALUES ('rebuild')`)
  }

  /** Close the underlying database. */
  close(): void {
    this.db.close()
  }

  // ── emails ────────────────────────────────────────────────────────────

  /** Total stored emails (all folders). */
  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM emails').get() as { n: number }).n
  }

  /** The IMAP UID for one local email, or null (locally created / never synced). */
  uidFor(id: string): number | null {
    const row = this.db.prepare('SELECT uid FROM emails WHERE id = ?').get(id) as { uid: number | null } | undefined
    return row?.uid ?? null
  }

  /** IMAP UIDs for a set of local email ids. */
  uidsFor(ids: readonly string[]): Map<string, number> {
    const map = new Map<string, number>()
    if (ids.length === 0) return map
    const rows = this.db
      .prepare(`SELECT id, uid FROM emails WHERE id IN (${ids.map(() => '?').join(',')}) AND uid IS NOT NULL`)
      .all(...ids) as { id: string; uid: number }[]
    for (const row of rows) map.set(row.id, row.uid)
    return map
  }

  /**
   * Record where the mailbox server had a message during a sync (WI2).
   * Sync facts only — never call this for local state changes; a local move
   * has not happened server-side until the mirror runs, and its UID is only
   * valid in the source folder. Called from the sync path (imap.storeMessage).
   */
  recordLocation(emailId: string, folder: string, uid: number): void {
    this.db
      .prepare(
        `INSERT INTO message_locations (email_id, folder, uid, last_seen_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(email_id, folder) DO UPDATE SET
           uid = excluded.uid,
           last_seen_at = excluded.last_seen_at`,
      )
      .run(emailId, folder, uid, new Date().toISOString())
  }

  /**
   * IMAP mirror targets (UID + the folder the UID is valid in) for a set of
   * local email ids. Resolved from `message_locations` — the most recent
   * `last_seen_at` wins when a message was seen in several folders (a
   * server-side move leaves the stale row behind) — falling back to
   * `emails.uid`/`emails.folder` for rows with no location yet. Resolve
   * before the local state change lands: a local move changes the visible
   * folder, and a UID is only valid inside its own mailbox.
   */
  targetsFor(ids: readonly string[]): Map<string, { uid: number; folder: string }> {
    const map = new Map<string, { uid: number; folder: string }>()
    if (ids.length === 0) return map
    const rows = this.db
      .prepare(
        `SELECT email_id AS id, uid, folder, last_seen_at
         FROM message_locations
         WHERE email_id IN (${ids.map(() => '?').join(',')})
         ORDER BY last_seen_at ASC, rowid ASC`,
      )
      .all(...ids) as { id: string; uid: number; folder: string }[]
    // Ascending by recency: later rows overwrite, so the newest location
    // ends up in the map. rowid breaks same-millisecond ties by write order
    // (a folder-name tiebreak would be arbitrary).
    for (const row of rows) map.set(row.id, { uid: row.uid, folder: row.folder })
    // Rows that predate the locations table (or whose uid was never
    // recorded) fall back to the emails row.
    const missing = ids.filter(id => !map.has(id))
    if (missing.length > 0) {
      const fallback = this.db
        .prepare(
          `SELECT id, uid, folder FROM emails
           WHERE id IN (${missing.map(() => '?').join(',')}) AND uid IS NOT NULL`,
        )
        .all(...missing) as { id: string; uid: number; folder: string }[]
      for (const row of fallback) map.set(row.id, { uid: row.uid, folder: row.folder })
    }
    return map
  }

  /**
   * Migration helper (idempotent, runs on schema init): seed
   * `message_locations` from the pre-existing `emails` rows so databases
   * created before the table still have mirror targets. Rows without a UID
   * have no known server location and are skipped. An email that already
   * has ANY location row is never backfilled — re-seeding from the (stale)
   * visible folder on every open would shadow the true location of a
   * message that was moved server-side after the first backfill.
   */
  private backfillLocations(): void {
    this.db
      .prepare(
        `INSERT INTO message_locations (email_id, folder, uid, last_seen_at)
         SELECT e.id, e.folder, e.uid, ?
         FROM emails e
         WHERE e.uid IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM message_locations l WHERE l.email_id = e.id
           )
         ON CONFLICT(email_id, folder) DO NOTHING`,
      )
      .run(new Date().toISOString())
  }

  /** Insert or update one email by message-id (or generated id). */
  upsertEmail(input: {
    id: string
    messageId: string | null
    folder: string
    inReplyTo: string | null
    subject: string
    sender: string
    senderName: string | null
    recipient: string
    snippet: string
    bodyText: string
    bodyHtml: string | null
    attachments: MailAttachment[]
    receivedAt: string
    unread: boolean
    flagged: boolean
    category: MailCategory | null
    uid?: number
  }): void {
    this.db
      .prepare(
        `INSERT INTO emails (
            id, message_id, folder, in_reply_to, subject, sender, sender_name,
            recipient, snippet, body_text, body_html, attachments_json,
            received_at, unread, flagged, category, uid
          ) VALUES (
            @id, @messageId, @folder, @inReplyTo, @subject, @sender, @senderName,
            @recipient, @snippet, @bodyText, @bodyHtml, @attachmentsJson,
            @receivedAt, @unread, @flagged, @category, @uid
          )
          -- L10 trade-off (documented in docs/architecture.md): on a
          -- message_id conflict the stored folder/uid are KEPT (first-synced
          -- folder wins). This stops duplicate deliveries in two synced
          -- folders from ping-ponging the row. The visible folder column
          -- therefore still does not track a move made server-side in
          -- another client — but mirror targeting does: the sync path also
          -- records the true server location in message_locations
          -- (see recordLocation), which targetsFor resolves.
          ON CONFLICT(message_id) DO UPDATE SET
            subject = excluded.subject,
            sender = excluded.sender,
            sender_name = excluded.sender_name,
            recipient = excluded.recipient,
            snippet = excluded.snippet,
            body_text = excluded.body_text,
            body_html = excluded.body_html,
            attachments_json = excluded.attachments_json,
            received_at = excluded.received_at,
            unread = excluded.unread,
            flagged = excluded.flagged,
            category = COALESCE(excluded.category, emails.category)
          ON CONFLICT(id) DO UPDATE SET
            folder = excluded.folder,
            subject = excluded.subject,
            sender = excluded.sender,
            sender_name = excluded.sender_name,
            recipient = excluded.recipient,
            snippet = excluded.snippet,
            body_text = excluded.body_text,
            body_html = excluded.body_html,
            attachments_json = excluded.attachments_json,
            received_at = excluded.received_at,
            unread = excluded.unread,
            flagged = excluded.flagged,
            category = COALESCE(excluded.category, emails.category)`,
      )
      .run({
        id: input.id,
        messageId: input.messageId,
        folder: input.folder,
        inReplyTo: input.inReplyTo,
        subject: input.subject,
        sender: input.sender,
        senderName: input.senderName,
        recipient: input.recipient,
        snippet: input.snippet,
        bodyText: input.bodyText,
        bodyHtml: input.bodyHtml,
        attachmentsJson: JSON.stringify(input.attachments),
        receivedAt: input.receivedAt,
        unread: input.unread ? 1 : 0,
        flagged: input.flagged ? 1 : 0,
        category: input.category,
        uid: input.uid ?? null,
      })
  }

  /** The shared list filters as SQL conditions (no WHERE prefix, no paging). */
  private listConditions(options?: MailListOptions): { conditions: string[]; params: Record<string, unknown> } {
    const conditions: string[] = []
    const params: Record<string, unknown> = {}
    if (options?.folder !== undefined) {
      conditions.push('folder = @folder')
      params.folder = options.folder
    }
    if (options?.unreadOnly) conditions.push('unread = 1')
    if (options?.category !== undefined) {
      conditions.push('category = @category')
      params.category = options.category
    }
    return { conditions, params }
  }

  private listRows(options?: MailListOptions): MailListItem[] {
    const { conditions, params } = this.listConditions(options)
    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
    const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200)
    const offset = Math.max(options?.offset ?? 0, 0)
    params.limit = limit
    params.offset = offset
    const rows = this.db
      .prepare(`SELECT * FROM emails ${whereSql} ORDER BY received_at DESC LIMIT @limit OFFSET @offset`)
      .all(params) as unknown as EmailRow[]
    return this.withSummaries(rows.map(toListItem))
  }

  /** Mark the items that have a stored summary — one IN query, not one per row. */
  private withSummaries(items: MailListItem[]): MailListItem[] {
    if (items.length === 0) return items
    const rows = this.db
      .prepare(`SELECT email_id FROM summaries WHERE email_id IN (${items.map(() => '?').join(',')})`)
      .all(...items.map(i => i.id)) as { email_id: string }[]
    const seen = new Set(rows.map(r => r.email_id))
    for (const item of items) item.summarized = seen.has(item.id)
    return items
  }

  /** List emails with filters; newest first. */
  list(options?: MailListOptions): MailListItem[] {
    const query = options?.query?.trim()
    if (query !== undefined && query !== '') {
      return this.queryRows(query, options)
    }
    return this.listRows(options)
  }

  /**
   * Filtered list via full-text search: the FTS/LIKE match is intersected
   * with the folder/unread/category filters in SQL and only then paginated,
   * so every page holds full pages of actual matches.
   */
  private queryRows(query: string, options: MailListOptions | undefined): MailListItem[] {
    const { conditions, params } = this.listConditions(options)
    const condSql = conditions.length > 0 ? ` AND ${conditions.join(' AND ')}` : ''
    const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200)
    const offset = Math.max(options?.offset ?? 0, 0)
    params.limit = limit
    params.offset = offset
    if (this.hasFts) {
      const ftsQuery = this.toFtsQuery(query)
      if (ftsQuery !== null) {
        try {
          const rows = this.db
            .prepare(
              `SELECT e.* FROM emails_fts f JOIN emails e ON e.rowid = f.rowid
               WHERE emails_fts MATCH @q${condSql}
               ORDER BY e.received_at DESC LIMIT @limit OFFSET @offset`,
            )
            .all({ ...params, q: ftsQuery }) as unknown as EmailRow[]
          // A successful FTS query is authoritative even when empty — an
          // empty page (offset past the last match) must NOT fall back to
          // LIKE, or the page contents and countList would disagree. Only
          // a failed query (FTS unusable for this input) degrades to LIKE.
          return this.withSummaries(rows.map(toListItem))
        } catch {
          // malformed FTS query — fall through to LIKE
        }
      }
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM emails
         WHERE (subject LIKE @like OR sender LIKE @like OR body_text LIKE @like)${condSql}
         ORDER BY received_at DESC LIMIT @limit OFFSET @offset`,
      )
      .all({ ...params, like: `%${query.replace(/[%_]/g, '')}%` }) as unknown as EmailRow[]
    return this.withSummaries(rows.map(toListItem))
  }

  /** Number of emails matching the list filters (ignoring limit/offset). */
  countList(options?: MailListOptions): number {
    const query = options?.query?.trim()
    const { conditions, params } = this.listConditions(options)
    const condSql = conditions.length > 0 ? ` AND ${conditions.join(' AND ')}` : ''
    if (query !== undefined && query !== '') {
      if (this.hasFts) {
        const ftsQuery = this.toFtsQuery(query)
        if (ftsQuery !== null) {
          try {
            const row = this.db
              .prepare(
                `SELECT COUNT(*) AS n FROM emails_fts f JOIN emails e ON e.rowid = f.rowid
                 WHERE emails_fts MATCH @q${condSql}`,
              )
              .get({ ...params, q: ftsQuery }) as { n: number }
            // Same rule as queryRows: a successful FTS count is authoritative
            // (0 is a real answer); only a failed query degrades to LIKE.
            return row.n
          } catch {
            // malformed FTS query — fall through to LIKE
          }
        }
      }
      const row = this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM emails
           WHERE (subject LIKE @like OR sender LIKE @like OR body_text LIKE @like)${condSql}`,
        )
        .get({ ...params, like: `%${query.replace(/[%_]/g, '')}%` }) as { n: number }
      return row.n
    }
    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM emails ${whereSql}`).get(params) as { n: number }
    return row.n
  }

  /** Read one full email. */
  read(id: string): MailEmail | null {
    const row = this.db.prepare('SELECT * FROM emails WHERE id = ?').get(id) as unknown as EmailRow | undefined
    if (row === undefined) return null
    const email: MailEmail = {
      ...toListItem(row),
      to: row.recipient,
      cc: '',
      bodyText: row.body_text,
      bodyHtml: row.body_html,
      attachments: parseAttachments(row.attachments_json),
    }
    email.summarized = this.summaryFor(id) !== null
    return email
  }

  /** Stored summary for one email, or null. */
  summaryFor(id: string): MailSummary | null {
    const row = this.db
      .prepare('SELECT summary, highlights_json, updated_at FROM summaries WHERE email_id = ?')
      .get(id) as { summary: string; highlights_json: string; updated_at: string } | undefined
    if (row === undefined) return null
    return {
      id,
      summary: row.summary,
      highlights: JSON.parse(row.highlights_json) as string[],
      updatedAt: row.updated_at,
    }
  }

  /**
   * FTS5 full-text search over subject/sender/body, with a LIKE fallback for
   * queries FTS cannot handle (see the module header for the rule).
   */
  search(query: string, limit = 25): MailListItem[] {
    const term = query.trim()
    if (term === '') return []
    // Clamp like the list paths (R5): SQLite treats LIMIT -1 as unlimited,
    // and 0/NaN would silently return nothing. Out-of-range asks get the
    // default page size rather than a surprise.
    limit = Number.isFinite(limit) && limit >= 1 ? Math.min(Math.floor(limit), 200) : 25
    if (this.hasFts) {
      try {
        const ftsQuery = this.toFtsQuery(term)
        if (ftsQuery !== null) {
          const ftsRows = this.db
            .prepare(
              `SELECT e.* FROM emails_fts f JOIN emails e ON e.rowid = f.rowid
               WHERE emails_fts MATCH @q ORDER BY rank LIMIT @limit`,
            )
            .all({ q: ftsQuery, limit }) as unknown as EmailRow[]
          // A successful FTS query is authoritative even when empty (same
          // rule as queryRows/countList); only a failed query degrades to LIKE.
          return ftsRows.map(toListItem)
        }
      } catch {
        // malformed FTS query — fall through to LIKE
      }
    }
    const like = `%${term.replace(/[%_]/g, '')}%`
    const rows = this.db
      .prepare(
        `SELECT * FROM emails
         WHERE subject LIKE @like OR sender LIKE @like OR body_text LIKE @like
         ORDER BY received_at DESC LIMIT @limit`,
      )
      .all({ like, limit }) as unknown as EmailRow[]
    return rows.map(toListItem)
  }

  /** Convert a free-text query into a safe FTS5 expression, or null. */
  private toFtsQuery(term: string): string | null {
    // Quote each word and AND them; drop FTS metacharacters that could
    // produce a syntax error.
    const words = term.split(/\s+/).map(w => w.replace(/[^a-zA-Z0-9._-]/g, ''))
    const quoted = words.filter(w => w !== '').map(w => `"${w}"`)
    if (quoted.length === 0) return null
    return quoted.join(' AND ')
  }

  /** Assign a category to a set of emails. */
  setCategory(ids: readonly string[], category: MailCategory): number {
    if (!MAIL_CATEGORIES.includes(category)) {
      throw new Error(`unknown category: ${String(category)}`)
    }
    if (ids.length === 0) return 0
    const stmt = this.db.prepare('UPDATE emails SET category = ? WHERE id = ?')
    const tx = this.db.transaction((list: readonly string[]) => {
      for (const id of list) stmt.run(category, id)
    })
    tx(ids)
    return (this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM emails WHERE category = ? AND id IN (${ids.map(() => '?').join(',')})`,
      )
      .get(category, ...ids) as { n: number }).n
  }

  /** Insert or replace summaries. */
  saveSummaries(entries: readonly { id: string; summary: string; highlights: string[] }[]): MailSummary[] {
    const stmt = this.db.prepare(
      `INSERT INTO summaries (email_id, summary, highlights_json, updated_at)
       VALUES (@id, @summary, @highlights, @updatedAt)
       ON CONFLICT(email_id) DO UPDATE SET
         summary = excluded.summary,
         highlights_json = excluded.highlights_json,
         updated_at = excluded.updated_at`,
    )
    const now = new Date().toISOString()
    const tx = this.db.transaction((list: readonly { id: string; summary: string; highlights: string[] }[]) => {
      for (const entry of list) {
        stmt.run({ id: entry.id, summary: entry.summary, highlights: JSON.stringify(entry.highlights), updatedAt: now })
      }
    })
    tx(entries)
    return this.summariesFor(entries.map(e => e.id))
  }

  /** Fetch stored summaries for a set of email ids. */
  summariesFor(ids: readonly string[]): MailSummary[] {
    if (ids.length === 0) return []
    const rows = this.db
      .prepare(
        `SELECT email_id, summary, highlights_json, updated_at FROM summaries
         WHERE email_id IN (${ids.map(() => '?').join(',')})`,
      )
      .all(...ids) as { email_id: string; summary: string; highlights_json: string; updated_at: string }[]
    return rows.map(r => ({
      id: r.email_id,
      summary: r.summary,
      highlights: JSON.parse(r.highlights_json) as string[],
      updatedAt: r.updated_at,
    }))
  }

  /** Apply batched actions to local state. Returns one entry per affected id. */
  applyActions(actions: readonly MailAction[]): MailActionResultEntry[] {
    const results: MailActionResultEntry[] = []
    for (const action of actions) {
      for (const id of action.ids) {
        try {
          const row = this.db.prepare('SELECT id, folder FROM emails WHERE id = ?').get(id)
          if (row === undefined) throw new Error('message not found')
          switch (action.action) {
            case 'read':
              this.db.prepare('UPDATE emails SET unread = 0 WHERE id = ?').run(id)
              break
            case 'unread':
              this.db.prepare('UPDATE emails SET unread = 1 WHERE id = ?').run(id)
              break
            case 'flag':
              this.db.prepare('UPDATE emails SET flagged = 1 WHERE id = ?').run(id)
              break
            case 'unflag':
              this.db.prepare('UPDATE emails SET flagged = 0 WHERE id = ?').run(id)
              break
            case 'archive':
              this.db.prepare("UPDATE emails SET folder = 'Archive', unread = 0 WHERE id = ?").run(id)
              break
            case 'delete':
              // Soft delete: move to the local Trash folder where the message
              // stays recoverable (the IMAP mirror moves it to the server's
              // trash mailbox too). A hard DELETE here would also drop the
              // stored UID and break mirroring of the message.
              this.db.prepare("UPDATE emails SET folder = 'Trash', unread = 0 WHERE id = ?").run(id)
              break
            case 'move':
              if (action.folder === undefined) throw new Error('move requires a folder')
              this.db.prepare('UPDATE emails SET folder = ? WHERE id = ?').run(action.folder, id)
              break
          }
          results.push({ id, applied: true })
        } catch (error) {
          results.push({ id, applied: false, error: error instanceof Error ? error.message : String(error) })
        }
      }
    }
    return results
  }

  /** Distinct folder names present in the store. */
  folders(): string[] {
    const rows = this.db.prepare('SELECT DISTINCT folder FROM emails ORDER BY folder').all() as { folder: string }[]
    return rows.map(r => r.folder)
  }

  /** Analytics snapshot over the last `days` days (all-time totals included). */
  stats(days = 30): MailStats {
    const all = this.db.prepare(`
      SELECT
        COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN unread = 1 THEN 1 ELSE 0 END), 0) AS unread,
        COALESCE(SUM(CASE WHEN flagged = 1 THEN 1 ELSE 0 END), 0) AS flagged
      FROM emails`).get() as { total: number; unread: number; flagged: number }
    const byFolderRows = this.db
      .prepare(`SELECT folder,
                       COUNT(*) AS total,
                       COALESCE(SUM(CASE WHEN unread = 1 THEN 1 ELSE 0 END), 0) AS unread
                FROM emails GROUP BY folder ORDER BY total DESC`)
      .all() as { folder: string; total: number; unread: number }[]
    const byCategory = Object.fromEntries(
      MAIL_CATEGORIES.map(c => [c, 0]),
    ) as Record<MailCategory, number>
    const categoryRows = this.db
      .prepare('SELECT category, COUNT(*) AS n FROM emails WHERE category IS NOT NULL GROUP BY category')
      .all() as { category: MailCategory; n: number }[]
    for (const row of categoryRows) byCategory[row.category] = row.n
    const topSenders = this.db
      .prepare('SELECT sender, COUNT(*) AS n FROM emails GROUP BY sender ORDER BY n DESC LIMIT 10')
      .all() as { sender: string; n: number }[]
    const since = new Date(Date.now() - days * 86_400_000).toISOString()
    const dailyRows = this.db
      .prepare(`SELECT substr(received_at, 1, 10) AS day, COUNT(*) AS n FROM emails
                WHERE received_at >= @since GROUP BY day ORDER BY day`)
      .all({ since }) as { day: string; n: number }[]
    const summariesPerDayRows = this.db
      .prepare(`SELECT substr(updated_at, 1, 10) AS day, COUNT(*) AS n FROM summaries
                WHERE updated_at >= @since GROUP BY day ORDER BY day`)
      .all({ since }) as { day: string; n: number }[]
    const uncategorized = (this.db.prepare('SELECT COUNT(*) AS n FROM emails WHERE category IS NULL').get() as { n: number }).n
    return {
      total: all.total,
      unread: all.unread,
      flagged: all.flagged,
      byFolder: Object.fromEntries(byFolderRows.map(r => [r.folder, { total: r.total, unread: r.unread }])),
      byCategory,
      uncategorized,
      topSenders: topSenders.map(r => ({ sender: r.sender, count: r.n })),
      daily: dailyRows.map(r => ({ date: r.day, count: r.n })),
      summariesPerDay: summariesPerDayRows.map(r => ({ date: r.day, count: r.n })),
    }
  }

  /** One-line mailbox overview for the agent system prompt. */
  overview(): string {
    const total = this.count()
    const unread = (this.db.prepare('SELECT COUNT(*) AS n FROM emails WHERE unread = 1').get() as { n: number }).n
    const folders = this.folders().join(', ')
    return total === 0
      ? 'Mailbox is empty.'
      : `${total} message(s), ${unread} unread, folders: ${folders}.`
  }

  // ── settings ──────────────────────────────────────────────────────────

  /** Read all settings as a flat object. */
  readSettings(): Record<string, string> {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]
    return Object.fromEntries(rows.map(r => [r.key, r.value]))
  }

  /** Persist settings entries (upsert). */
  writeSettings(entries: Record<string, string>): void {
    const stmt = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
    const tx = this.db.transaction((list: Record<string, string>) => {
      for (const [key, value] of Object.entries(list)) stmt.run(key, value)
    })
    tx(entries)
  }

  // ── sync state ────────────────────────────────────────────────────────

  /** Last synchronized UID per folder. */
  syncState(): Record<string, number> {
    const rows = this.db.prepare('SELECT folder, last_uid FROM sync_state').all() as { folder: string; last_uid: number }[]
    return Object.fromEntries(rows.map(r => [r.folder, r.last_uid]))
  }

  /** Record the sync cursor for a folder. */
  setSyncState(folder: string, lastUid: number): void {
    this.db
      .prepare(
        `INSERT INTO sync_state (folder, last_uid, last_sync_at) VALUES (?, ?, ?)
         ON CONFLICT(folder) DO UPDATE SET last_uid = excluded.last_uid, last_sync_at = excluded.last_sync_at`,
      )
      .run(folder, lastUid, new Date().toISOString())
  }
}
