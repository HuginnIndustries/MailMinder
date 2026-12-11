/**
 * Store tests: schema, upsert semantics, filters, FTS search, categories,
 * actions, summaries, stats shapes, settings, and sync cursors.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { MAIL_CATEGORIES, type MailAttachment, type MailCategory } from '@mailminder/shared'
import { Store } from '../src/store.ts'

function makeEmail(overrides: Record<string, unknown> = {}) {
  return {
    id: `e_${Math.random().toString(36).slice(2, 10)}`,
    messageId: null as string | null,
    folder: 'INBOX',
    inReplyTo: null as string | null,
    subject: 'Test subject',
    sender: 'alice@example.com',
    senderName: 'Alice',
    recipient: 'you@localhost',
    snippet: 'a snippet',
    bodyText: 'The body mentions quantum entanglement.',
    bodyHtml: null as string | null,
    attachments: [] as MailAttachment[],
    receivedAt: new Date().toISOString(),
    unread: true,
    flagged: false,
    category: null as MailCategory | null,
    ...overrides,
  }
}

describe('Store', () => {
  let store: Store
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mailminder-store-'))
    store = new Store(join(dir, 'test.db'))
  })

  afterEach(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('round-trips a full email through upsertEmail/read', () => {
    const attachments: MailAttachment[] = [{ filename: 'report.pdf', size: 1234, contentType: 'application/pdf' }]
    const input = makeEmail({
      id: 'e_1',
      messageId: '<m1@example.com>',
      senderName: 'Alice Zhang',
      bodyHtml: '<p>html</p>',
      attachments,
      unread: true,
    })
    store.upsertEmail(input)
    const email = store.read('e_1')
    expect(email).not.toBeNull()
    expect(email?.id).toBe('e_1')
    expect(email?.subject).toBe('Test subject')
    expect(email?.sender).toBe('alice@example.com')
    expect(email?.senderName).toBe('Alice Zhang')
    expect(email?.bodyText).toContain('quantum entanglement')
    expect(email?.bodyHtml).toBe('<p>html</p>')
    expect(email?.attachments).toEqual(attachments)
    expect(email?.unread).toBe(true)
    expect(email?.summarized).toBe(false)
    expect(store.read('missing')).toBeNull()
  })

  it('dedupes upserts by message_id and preserves stored category', () => {
    store.upsertEmail(makeEmail({ id: 'e_1', messageId: '<m1@example.com>' }))
    store.setCategory(['e_1'], 'work')
    // Re-sync of the same message with a null category must not wipe it.
    store.upsertEmail(makeEmail({
      id: 'other-local-id',
      messageId: '<m1@example.com>',
      subject: 'Test subject v2',
    }))
    expect(store.count()).toBe(1)
    const email = store.read('e_1')
    expect(email?.subject).toBe('Test subject v2')
    expect(email?.category).toBe('work')
  })

  it('lists newest first with folder/unread/category filters and pagination', () => {
    const now = Date.now()
    const iso = (min: number) => new Date(now - min * 60_000).toISOString()
    store.upsertEmail(makeEmail({ id: 'a', receivedAt: iso(30), unread: true, folder: 'INBOX' }))
    store.upsertEmail(makeEmail({ id: 'b', receivedAt: iso(20), unread: false, folder: 'INBOX', category: 'work' as MailCategory }))
    store.upsertEmail(makeEmail({ id: 'c', receivedAt: iso(10), unread: true, folder: 'Archive' }))
    store.upsertEmail(makeEmail({ id: 'd', receivedAt: iso(5), unread: true, folder: 'INBOX', category: 'finance' as MailCategory }))

    const all = store.list()
    expect(all.map(i => i.id)).toEqual(['d', 'c', 'b', 'a'])

    const inbox = store.list({ folder: 'INBOX' })
    expect(inbox.map(i => i.id)).toEqual(['d', 'b', 'a'])

    const unreadInbox = store.list({ folder: 'INBOX', unreadOnly: true })
    expect(unreadInbox.map(i => i.id)).toEqual(['d', 'a'])

    const work = store.list({ category: 'work' })
    expect(work.map(i => i.id)).toEqual(['b'])

    const page = store.list({ limit: 2, offset: 1 })
    expect(page.map(i => i.id)).toEqual(['c', 'b'])
  })

  it('lists via the search path when a query is given', () => {
    store.upsertEmail(makeEmail({ id: 'a', subject: 'Quantum physics digest' }))
    store.upsertEmail(makeEmail({ id: 'b', bodyText: 'Nothing special in here.' }))
    const hits = store.list({ query: 'quantum' })
    expect(hits.map(i => i.id)).toContain('a')
    expect(hits.map(i => i.id)).not.toContain('b')
  })

  it('searches subject, sender, and body via FTS (LIKE only when FTS is unusable)', () => {
    store.upsertEmail(makeEmail({ id: 's', subject: 'Quarterly earnings call' }))
    store.upsertEmail(makeEmail({ id: 'd', sender: 'bob@quantum.example', bodyText: 'regular text' }))
    store.upsertEmail(makeEmail({ id: 'b', bodyText: 'We discussed quantum tunneling at length.' }))

    const bySubject = store.search('earnings')
    expect(bySubject.map(i => i.id)).toContain('s')

    // The FTS tokenizer splits 'bob@quantum.example' into the tokens
    // bob/quantum/example, so searching the token 'quantum' finds the sender
    // (and the body row that mentions it).
    const bySenderToken = store.search('quantum')
    expect(bySenderToken.map(i => i.id)).toContain('d')
    expect(bySenderToken.map(i => i.id)).toContain('b')

    const byBody = store.search('tunneling')
    expect(byBody.map(i => i.id)).toContain('b')

    // A successful-but-empty FTS match is final — no LIKE recall (follow-up 1):
    // 'bob@quantum' is not an FTS token, so it matches nothing.
    expect(store.search('bob@quantum')).toEqual([])

    expect(store.search('')).toEqual([])
    expect(store.search('   ')).toEqual([])
  })

  it('clamps the search limit: negatives/zero/NaN fall back, and never more than 200 (R5)', () => {
    for (let i = 0; i < 30; i++) {
      store.upsertEmail(makeEmail({ id: `lim${i}`, subject: 'clamped needle' }))
    }
    // SQLite treats LIMIT -1 as unlimited and 0 as empty; both must fall
    // back to the default page size instead.
    expect(store.search('clamped', -1).length).toBe(25)
    expect(store.search('clamped', 0).length).toBe(25)
    expect(store.search('clamped', Number.NaN).length).toBe(25)
    expect(store.search('clamped', 10_000).length).toBeLessThanOrEqual(200)
    expect(store.search('clamped', 5).length).toBe(5)
  })

  it('applies query and folder filters before paginating (not per-page)', () => {
    // Regression (M2): the old query path paginated first and intersected
    // the folder filter per page, so page 2 could miss matching messages.
    const now = Date.now()
    const iso = (min: number) => new Date(now - min * 60_000).toISOString()
    for (let i = 0; i < 12; i++) {
      store.upsertEmail(makeEmail({
        id: `m${i}`,
        receivedAt: iso((12 - i) * 5),
        subject: i % 2 === 0 ? `invoice quantum ${i}` : `newsletter ${i}`,
        bodyText: i % 2 === 0 ? `payment due ${i}` : `news items ${i}`,
        folder: i % 3 === 0 ? 'Archive' : 'INBOX',
      }))
    }
    const options = { query: 'quantum', folder: 'INBOX', limit: 2 }
    const page1 = store.list({ ...options, offset: 0 })
    const page2 = store.list({ ...options, offset: 2 })
    const page3 = store.list({ ...options, offset: 4 })
    const seen = new Set<string>()
    for (const page of [page1, page2, page3]) {
      for (const item of page) {
        expect(item.folder).toBe('INBOX')
        expect(item.subject).toContain('quantum')
        expect(seen.has(item.id)).toBe(false)
        seen.add(item.id)
      }
    }
    // quantum: 6 messages (even i), of which i%3!==0 → 4 in INBOX.
    expect(store.countList({ query: 'quantum', folder: 'INBOX' })).toBe(4)
    expect([...seen].sort()).toEqual(['m10', 'm2', 'm4', 'm8'])
    // Newest-first order preserved across the page boundary.
    expect(page1.map(i => i.id)).toEqual(['m10', 'm8'])
    expect(page2.map(i => i.id)).toEqual(['m4', 'm2'])
    expect(page3).toEqual([])
    // No duplicates and no omissions across pages.
    expect(page1.length + page2.length + page3.length).toBe(4)
  })

  it('treats a successful empty FTS page as empty (no LIKE fallback past the last match)', () => {
    // Regression (follow-up 1): queryRows/countList re-ran the LIKE fallback
    // whenever FTS returned zero rows, so paging past the last FTS match
    // surfaced LIKE-only rows while countList reported the FTS total.
    const now = Date.now()
    const iso = (min: number) => new Date(now - min * 60_000).toISOString()
    // FTS token "quantum" matches q1/q2 only; LIKE %quantum% additionally
    // matches the substring inside "quantumly" (l1/l2).
    store.upsertEmail(makeEmail({ id: 'q2', receivedAt: iso(1), subject: 'quantum invoice two', bodyText: 'payment due two' }))
    store.upsertEmail(makeEmail({ id: 'q1', receivedAt: iso(2), subject: 'quantum invoice one', bodyText: 'payment due one' }))
    store.upsertEmail(makeEmail({ id: 'l2', receivedAt: iso(3), subject: 'quantumly second', bodyText: 'nothing else' }))
    store.upsertEmail(makeEmail({ id: 'l1', receivedAt: iso(4), subject: 'quantumly first', bodyText: 'nothing else' }))
    expect(store.countList({ query: 'quantum' })).toBe(2)
    expect(store.list({ query: 'quantum', limit: 10, offset: 0 }).map(r => r.id)).toEqual(['q2', 'q1'])
    // Past the last FTS match the page is empty — LIKE-only rows must not leak in.
    expect(store.list({ query: 'quantum', limit: 10, offset: 2 })).toEqual([])
    // search() follows the same rule: FTS results are authoritative when FTS ran.
    expect(store.search('quantum').map(r => r.id).sort()).toEqual(['q1', 'q2'])
  })

  it('counts list results with the same filters as list() (incl. query path)', () => {
    store.upsertEmail(makeEmail({ id: 'a', subject: 'quarterly report', folder: 'INBOX' }))
    store.upsertEmail(makeEmail({ id: 'b', subject: 'quarterly noise', folder: 'Archive' }))
    store.upsertEmail(makeEmail({ id: 'c', subject: 'other', folder: 'INBOX' }))
    expect(store.countList({})).toBe(3)
    expect(store.countList({ folder: 'INBOX' })).toBe(2)
    expect(store.countList({ query: 'quarterly' })).toBe(2)
    expect(store.countList({ query: 'quarterly', folder: 'Archive' })).toBe(1)
    expect(store.countList({ query: 'quarterly', limit: 1, offset: 5 })).toBe(2) // limit/offset ignored
  })

  it('keeps the stored folder when a re-sync of the same message_id lands in another folder', () => {
    // Regression (L10): a duplicate delivery of the same message to a second
    // folder used to move the row back and forth (folder ping-pong).
    store.upsertEmail(makeEmail({ id: 'a', messageId: '<dup@example.com>', folder: 'INBOX' }))
    store.upsertEmail(makeEmail({ id: 'a', messageId: '<dup@example.com>', folder: 'Sent' }))
    expect(store.count()).toBe(1)
    expect(store.read('a')?.folder).toBe('INBOX') // first-synced folder wins
    // …and a plain id-based update (ON CONFLICT(id)) still updates the folder.
    store.upsertEmail(makeEmail({ id: 'a', folder: 'Archive' }))
    expect(store.read('a')?.folder).toBe('Archive')
  })

  it('assigns categories and rejects unknown ones', () => {
    store.upsertEmail(makeEmail({ id: 'a' }))
    store.upsertEmail(makeEmail({ id: 'b' }))
    store.upsertEmail(makeEmail({ id: 'c' }))
    expect(store.setCategory(['a', 'b'], 'finance')).toBe(2)
    expect(store.setCategory([], 'finance')).toBe(0)
    expect(store.setCategory(['a', 'ghost'], 'work')).toBe(1)
    expect(() => store.setCategory(['a'], 'hobby' as MailCategory)).toThrow(/unknown category/)
    const row = store.read('a')
    expect(row?.category).toBe('work')
  })

  it('applies actions per-id and reports failures without aborting the batch', () => {
    store.upsertEmail(makeEmail({ id: 'a', unread: true }))
    store.upsertEmail(makeEmail({ id: 'b', folder: 'INBOX' }))
    store.upsertEmail(makeEmail({ id: 'c' }))

    const results = store.applyActions([
      { ids: ['a', 'ghost'], action: 'read' },
      { ids: ['b'], action: 'archive' },
      { ids: ['c'], action: 'move', folder: 'Triaged' },
      { ids: ['c'], action: 'flag' },
      { ids: ['c'], action: 'unflag' },
      { ids: ['b'], action: 'move' },
    ])

    const byId = new Map(results.map(r => [r.id, r])) // last entry per id wins
    expect(byId.get('a')?.applied).toBe(true)
    expect(byId.get('ghost')?.applied).toBe(false)
    expect(byId.get('ghost')?.error).toMatch(/not found/)
    // b's archive succeeded (verified via the store below); its later folder-less move failed
    expect(byId.get('b')?.applied).toBe(false)
    expect(byId.get('b')?.error).toMatch(/folder/)
    expect(results.filter(r => r.id === 'b' && r.applied)).toHaveLength(1)
    expect(byId.get('c')?.applied).toBe(true)

    const a = store.read('a')
    expect(a?.unread).toBe(false)
    const b = store.read('b')
    expect(b?.folder).toBe('Archive')
    const c = store.read('c')
    expect(c?.folder).toBe('Triaged')
    expect(c?.flagged).toBe(false)

    const del = store.applyActions([{ ids: ['c'], action: 'delete' }])
    expect(del[0]?.applied).toBe(true)
    // Soft delete: the row survives in the local Trash folder (recoverable),
    // it is not hard-deleted.
    expect(store.read('c')).not.toBeNull()
    expect(store.read('c')?.folder).toBe('Trash')
  })

  it('keeps summaries when an email is (soft) deleted', () => {
    store.upsertEmail(makeEmail({ id: 'a' }))
    store.saveSummaries([{ id: 'a', summary: 'short', highlights: ['h1'] }])
    expect(store.read('a')?.summarized).toBe(true)
    expect(store.applyActions([{ ids: ['a'], action: 'delete' }])[0]?.applied).toBe(true)
    // The row still exists (in Trash), so the summary rides along.
    expect(store.read('a')?.summarized).toBe(true)
    expect(store.summaryFor('a')?.summary).toBe('short')
  })

  it('makes deletes recoverable from the local Trash folder', () => {
    store.upsertEmail(makeEmail({ id: 'a', uid: 42, folder: 'INBOX' }))
    store.applyActions([{ ids: ['a'], action: 'delete' }])
    expect(store.read('a')?.folder).toBe('Trash')
    // The stored UID survives, so the IMAP mirror can still find the message.
    expect(store.uidFor('a')).toBe(42)
    expect(store.targetsFor(['a']).get('a')).toEqual({ uid: 42, folder: 'Trash' })
    // And a plain move brings it back.
    store.applyActions([{ ids: ['a'], action: 'move', folder: 'INBOX' }])
    expect(store.read('a')?.folder).toBe('INBOX')
  })

  it('saves and upserts summaries and flags items as summarized', () => {
    store.upsertEmail(makeEmail({ id: 'a' }))
    store.upsertEmail(makeEmail({ id: 'b' }))
    const saved = store.saveSummaries([
      { id: 'a', summary: 'first', highlights: ['h1'] },
      { id: 'b', summary: 'second', highlights: [] },
    ])
    expect(saved).toHaveLength(2)
    expect(store.read('a')?.summarized).toBe(true)
    expect(store.list({ limit: 10 }).find(i => i.id === 'b')?.summarized).toBe(true)

    store.saveSummaries([{ id: 'a', summary: 'updated', highlights: ['h2', 'h3'] }])
    const summary = store.summaryFor('a')
    expect(summary?.summary).toBe('updated')
    expect(summary?.highlights).toEqual(['h2', 'h3'])
    expect(store.summariesFor(['a', 'b'])).toHaveLength(2)
    expect(store.summariesFor([])).toEqual([])
  })

  it('returns MailStats with the exact shared shapes', () => {
    const now = Date.now()
    store.upsertEmail(makeEmail({ id: 'a', unread: true, category: 'work', receivedAt: new Date(now).toISOString() }))
    store.upsertEmail(makeEmail({ id: 'b', unread: false, category: 'work', receivedAt: new Date(now - 86_400_000).toISOString() }))
    store.upsertEmail(makeEmail({ id: 'c', unread: true, folder: 'Archive', receivedAt: new Date(now - 2 * 86_400_000).toISOString() }))
    store.saveSummaries([{ id: 'a', summary: 's', highlights: [] }])

    const stats = store.stats(30)
    expect(stats.total).toBe(3)
    expect(stats.unread).toBe(2)
    expect(stats.flagged).toBe(0)
    expect(stats.byFolder.INBOX).toEqual({ total: 2, unread: 1 })
    expect(stats.byFolder.Archive).toEqual({ total: 1, unread: 1 })
    for (const category of MAIL_CATEGORIES) {
      expect(stats.byCategory[category]).toBeGreaterThanOrEqual(0)
    }
    expect(stats.byCategory.work).toBe(2)
    expect(stats.uncategorized).toBe(1)
    expect(stats.topSenders[0]).toEqual({ sender: 'alice@example.com', count: 3 })
    expect(stats.daily).toEqual(
      expect.arrayContaining([expect.objectContaining({ date: new Date(now).toISOString().slice(0, 10), count: 1 })]),
    )
    expect(stats.summariesPerDay[0]?.count).toBe(1)
  })

  it('reports one-line overview', () => {
    expect(store.overview()).toBe('Mailbox is empty.')
    store.upsertEmail(makeEmail({ id: 'a', unread: true }))
    store.upsertEmail(makeEmail({ id: 'b', unread: false, folder: 'Archive' }))
    expect(store.overview()).toBe('2 message(s), 1 unread, folders: Archive, INBOX.')
  })

  it('round-trips settings', () => {
    expect(store.readSettings()).toEqual({})
    store.writeSettings({ imap_host: 'mail.example', llm_model: 'llama3.1' })
    store.writeSettings({ llm_model: 'qwen2.5' })
    const settings = store.readSettings()
    expect(settings.imap_host).toBe('mail.example')
    expect(settings.llm_model).toBe('qwen2.5')
  })

  it('tracks per-folder sync cursors', () => {
    expect(store.syncState()).toEqual({})
    store.setSyncState('INBOX', 42)
    store.setSyncState('INBOX', 47)
    store.setSyncState('Archive', 3)
    const state = store.syncState()
    expect(state.INBOX).toBe(47)
    expect(state.Archive).toBe(3)
  })

  it('maps IMAP uids back to local ids', () => {
    store.upsertEmail(makeEmail({ id: 'a', uid: 11 }))
    store.upsertEmail(makeEmail({ id: 'b' }))
    expect(store.uidFor('a')).toBe(11)
    expect(store.uidFor('b')).toBeNull()
    expect(store.uidFor('ghost')).toBeNull()
    expect(store.uidsFor(['a', 'b', 'ghost'])).toEqual(new Map([['a', 11]]))
    expect(store.uidsFor([])).toEqual(new Map())
  })

  it('resolves id → {uid, folder} mirror targets in one pass', () => {
    store.upsertEmail(makeEmail({ id: 'a', uid: 11, folder: 'INBOX' }))
    store.upsertEmail(makeEmail({ id: 'b', folder: 'Archive' })) // no uid
    const targets = store.targetsFor(['a', 'b', 'ghost'])
    expect(targets.get('a')).toEqual({ uid: 11, folder: 'INBOX' })
    expect(targets.has('b')).toBe(false)
    expect(targets.has('ghost')).toBe(false)
    expect(store.targetsFor([])).toEqual(new Map())
    // Dedupes repeated ids without duplicating work.
    expect(store.targetsFor(['a', 'a']).size).toBe(1)
  })

  it('lists distinct folders', () => {
    store.upsertEmail(makeEmail({ id: 'a', folder: 'INBOX' }))
    store.upsertEmail(makeEmail({ id: 'b', folder: 'Archive' }))
    expect(store.folders()).toEqual(['Archive', 'INBOX'])
  })

  describe('message_locations (WI2)', () => {
    it('mirror targets follow a server-side move; the visible folder does not', () => {
      // Sync #1: the message arrives in INBOX with uid 100.
      store.upsertEmail(makeEmail({ id: 'm1', messageId: '<mv@example.com>', folder: 'INBOX', uid: 100 }))
      store.recordLocation('m1', 'INBOX', 100)

      // The user moves it to Archive in another client. The next sync of
      // Archive re-delivers it with a new uid; the L10 conflict rule keeps
      // the first-synced folder on the emails row.
      store.upsertEmail(makeEmail({
        id: 'm1',
        messageId: '<mv@example.com>',
        folder: 'Archive',
        uid: 250,
        subject: 'moved subject',
      }))
      store.recordLocation('m1', 'Archive', 250)

      // Visible folder: unchanged (local truth, L10).
      expect(store.read('m1')?.folder).toBe('INBOX')
      // Mirror target: the most recent location wins over the stale INBOX row.
      expect(store.targetsFor(['m1']).get('m1')).toEqual({ uid: 250, folder: 'Archive' })
    })

    it('backfills message_locations for rows that predate the table', () => {
      // A database from before the table existed: raw emails table only,
      // one row with a UID and one without.
      const dir2 = mkdtempSync(join(tmpdir(), 'mailminder-locations-'))
      try {
        const raw = new Database(join(dir2, 'legacy.db'))
        raw.exec(`
          CREATE TABLE emails (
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
            category TEXT,
            uid INTEGER
          )
        `)
        const insert = raw.prepare(
          'INSERT INTO emails (id, folder, sender, received_at, uid) VALUES (?, ?, ?, ?, ?)',
        )
        insert.run('old_1', 'INBOX', 'a@example.com', new Date().toISOString(), 7)
        insert.run('old_2', 'Archive', 'a@example.com', new Date().toISOString(), null)
        raw.close()

        const legacy = new Store(join(dir2, 'legacy.db'))
        // The UID-carrying row got a location; the UID-less row got none.
        expect(legacy.targetsFor(['old_1']).get('old_1')).toEqual({ uid: 7, folder: 'INBOX' })
        expect(legacy.targetsFor(['old_2']).has('old_2')).toBe(false)
        // Assert the table DIRECTLY (R3): targetsFor falls back to
        // emails.uid/folder, so the assertions above would still pass if
        // backfillLocations() were removed — only the rows themselves prove
        // the backfill ran.
        const probe = new Database(join(dir2, 'legacy.db'), { readonly: true })
        try {
          const rows = probe
            .prepare('SELECT email_id, folder, uid FROM message_locations ORDER BY email_id')
            .all() as { email_id: string; folder: string; uid: number }[]
          expect(rows).toEqual([{ email_id: 'old_1', folder: 'INBOX', uid: 7 }])
        } finally {
          probe.close()
        }
        legacy.close()
      } finally {
        rmSync(dir2, { recursive: true, force: true })
      }
    })

    it('backfill on re-open does not shadow a newer location', () => {
      const file = join(dir, 're.db')
      const first = new Store(file)
      first.upsertEmail(makeEmail({ id: 'r1', uid: 5, folder: 'INBOX' }))
      first.recordLocation('r1', 'Archive', 99)
      first.close()

      // Re-opening runs the backfill again; r1 already has a location, so
      // the stale (INBOX, 5) emails row must not gain a fresh timestamp and
      // shadow the true Archive location.
      const second = new Store(file)
      expect(second.targetsFor(['r1']).get('r1')).toEqual({ uid: 99, folder: 'Archive' })
      second.close()
    })
  })
})
