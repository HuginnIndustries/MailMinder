/**
 * IMAP mirror tests: local actions must translate to the correct IMAP flag /
 * move commands. The fake client models the real imapflow contract:
 *
 *  - a mailbox must be selected (mailboxOpen) before message commands run;
 *  - UIDs are per-mailbox: the same UID number in two mailboxes is two
 *    different messages, and a move re-UIDs the message in the destination;
 *  - `list()` reports each mailbox's path and special-use attribute;
 *  - mailboxCreate adds the mailbox (and rejects a duplicate).
 *
 * A real store backs the id → {uid, folder} mapping.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/store.ts'
import { ImapSyncer, type MirrorTarget } from '../src/imap.ts'

/** One message inside a fake mailbox. */
interface FakeMessage {
  uid: number
  flags: Set<string>
}

/** One mailbox: a path, an optional special-use attribute, and its messages. */
class FakeMailbox {
  readonly messages = new Map<number, FakeMessage>()

  constructor(
    readonly path: string,
    readonly specialUse?: string,
  ) {}

  nextUid(): number {
    let max = 0
    for (const uid of this.messages.keys()) max = Math.max(max, uid)
    return max + 1
  }

  add(uid: number, flags = new Set<string>()): FakeMessage {
    const message: FakeMessage = { uid, flags }
    this.messages.set(uid, message)
    return message
  }
}

/** Stateful stand-in for ImapFlow enforcing the selected-mailbox contract. */
class FakeImapClient {
  readonly mailboxes = new Map<string, FakeMailbox>()
  selected: FakeMailbox | null = null
  readonly created: string[] = []
  readonly flagOps: string[] = []
  readonly moves: Array<{ from: string; uid: number; to: string; newUid: number }> = []
  /** Number of messageFlagsAdd calls that should throw (consumed one by one). */
  failFlagAdds = 0

  addMailbox(path: string, specialUse?: string): FakeMailbox {
    const box = new FakeMailbox(path, specialUse)
    this.mailboxes.set(path, box)
    return box
  }

  async mailboxOpen(path: string): Promise<{ uidNext: number }> {
    const box = this.mailboxes.get(path)
    if (box === undefined) throw new Error(`NO (mailbox doesn't exist): ${path}`)
    this.selected = box
    return { uidNext: box.nextUid() }
  }

  async mailboxClose(): Promise<void> {
    this.selected = null
  }

  async list(): Promise<Array<{ path: string; specialUse?: string }>> {
    return [...this.mailboxes.values()].map(m => ({ path: m.path, specialUse: m.specialUse }))
  }

  async mailboxCreate(path: string): Promise<void> {
    if (this.mailboxes.has(path)) throw new Error(`mailbox exists: ${path}`)
    this.created.push(path)
    this.addMailbox(path)
  }

  private requireSelected(): FakeMailbox {
    if (this.selected === null) throw new Error('No mailbox selected')
    return this.selected
  }

  private messageFor(range: string): { box: FakeMailbox; message: FakeMessage } {
    const box = this.requireSelected()
    const uid = Number(range.replace(/^UID /, ''))
    const message = box.messages.get(uid)
    if (message === undefined) throw new Error(`UID ${uid} not found in ${box.path}`)
    return { box, message }
  }

  async messageFlagsAdd(range: string, flags: readonly string[]): Promise<boolean> {
    if (this.failFlagAdds > 0) {
      this.failFlagAdds -= 1
      throw new Error('injected flag failure')
    }
    const { box, message } = this.messageFor(range)
    for (const flag of flags) message.flags.add(flag)
    this.flagOps.push(`add ${box.path}:${message.uid} ${flags.join(',')}`)
    return true
  }

  async messageFlagsRemove(range: string, flags: readonly string[]): Promise<boolean> {
    const { box, message } = this.messageFor(range)
    for (const flag of flags) message.flags.delete(flag)
    this.flagOps.push(`remove ${box.path}:${message.uid} ${flags.join(',')}`)
    return true
  }

  /** MOVE: removes the message from the selected mailbox and re-UIDs it in the destination. */
  async messageMove(range: string, target: string): Promise<void> {
    const { box, message } = this.messageFor(range)
    const dest = this.mailboxes.get(target)
    if (dest === undefined) throw new Error(`NO (mailbox doesn't exist): ${target}`)
    const sourceUid = message.uid
    box.messages.delete(message.uid)
    const newUid = dest.nextUid()
    message.uid = newUid
    dest.messages.set(newUid, message)
    this.moves.push({ from: box.path, uid: sourceUid, to: target, newUid })
  }
}

function makeClient(trashPath = 'Postbox/Trash'): FakeImapClient {
  const client = new FakeImapClient()
  client.addMailbox('INBOX')
  client.addMailbox(trashPath, '\\Trash')
  return client
}

function injectClient(syncer: ImapSyncer, client: FakeImapClient): void {
  ;(syncer as unknown as { client: unknown }).client = client
  ;(syncer as unknown as { config: unknown }).config = {
    host: 'imap.test',
    port: 993,
    tls: 'implicit',
    user: 'u',
    pass: 'p',
    folders: ['INBOX'],
  }
}

function seedEmail(store: Store, id: string, uid: number, folder = 'INBOX'): void {
  store.upsertEmail({
    id,
    messageId: `m-${id}`,
    folder,
    inReplyTo: null,
    subject: id,
    sender: 's@example.com',
    senderName: null,
    recipient: 'you@localhost',
    snippet: '',
    bodyText: '',
    bodyHtml: null,
    attachments: [],
    receivedAt: new Date().toISOString(),
    unread: true,
    flagged: false,
    category: null,
    uid,
  })
}

describe('ImapSyncer.mirrorActions', () => {
  let store: Store
  let dir: string
  let syncer: ImapSyncer
  let client: FakeImapClient

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mailminder-imap-'))
    store = new Store(join(dir, 'test.db'))
    syncer = new ImapSyncer(store)
    client = makeClient()
    injectClient(syncer, client)
    seedEmail(store, 'a', 10)
    seedEmail(store, 'b', 20)
    seedEmail(store, 'c', 30)
    const inbox = client.mailboxes.get('INBOX')!
    inbox.add(10)
    inbox.add(20)
    inbox.add(30)
  })

  afterEach(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('read adds \\Seen, unread removes it', async () => {
    await syncer.mirrorActions([{ ids: ['a'], action: 'read' }])
    expect(client.flagOps).toContain('add INBOX:10 \\Seen')
    expect(client.selected).toBeNull() // mailbox closed after the batch

    await syncer.mirrorActions([{ ids: ['a'], action: 'unread' }])
    expect(client.flagOps).toContain('remove INBOX:10 \\Seen')
  })

  it('flag adds \\Flagged, unflag removes it', async () => {
    await syncer.mirrorActions([{ ids: ['b'], action: 'flag' }])
    expect(client.flagOps).toContain('add INBOX:20 \\Flagged')

    await syncer.mirrorActions([{ ids: ['b'], action: 'unflag' }])
    expect(client.flagOps).toContain('remove INBOX:20 \\Flagged')
  })

  it('archive/delete/move target the right folders', async () => {
    await syncer.mirrorActions([
      { ids: ['a'], action: 'archive' },
      { ids: ['b'], action: 'delete' },
      { ids: ['c'], action: 'move', folder: 'Projects' },
    ])
    // archive: no Archive mailbox exists yet, so it is created (as 'Archive',
    // never a special-use attribute string) and the move retried.
    expect(client.created).toContain('Archive')
    // delete: resolved to the server's real trash path via special-use,
    // never a literal '\Trash' mailbox name.
    const trashMove = client.moves.find(m => m.to === 'Postbox/Trash')
    expect(trashMove).toBeDefined()
    // move: created on demand.
    expect(client.created).toContain('Projects')
    const movesTo = client.moves.map(m => m.to).sort()
    expect(movesTo).toEqual(['Archive', 'Postbox/Trash', 'Projects'])
    for (const move of client.moves) {
      expect(move.from).toBe('INBOX')
    }
  })

  it('falls back to the plain Trash name when the server reports no special-use', async () => {
    const plain = new FakeImapClient()
    plain.addMailbox('INBOX').add(10)
    plain.addMailbox('Trash')
    injectClient(syncer, plain)
    await syncer.mirrorActions([{ ids: ['a'], action: 'delete' }])
    expect(plain.moves.map(m => m.to)).toEqual(['Trash'])
  })

  it('opens each source folder before its operations (UIDs are per-mailbox)', async () => {
    // Two messages with the SAME uid number in different mailboxes — a
    // per-mailbox contract: each operation must hit the message in its own
    // source mailbox, and the syncer must select that mailbox first.
    seedEmail(store, 'x', 10, 'Projects')
    client.addMailbox('Projects').add(10) // INBOX already has uid 10 (message 'a')

    await syncer.mirrorActions([
      { ids: ['a'], action: 'read' }, // INBOX uid 10
      { ids: ['x'], action: 'flag' }, // Projects uid 10
    ])
    const inboxMessage = client.mailboxes.get('INBOX')?.messages.get(10)
    const projectsMessage = client.mailboxes.get('Projects')?.messages.get(10)
    expect(inboxMessage?.flags.has('\\Seen')).toBe(true)
    expect(projectsMessage?.flags.has('\\Flagged')).toBe(true)
    expect(inboxMessage?.flags.has('\\Flagged')).toBe(false)
    expect(projectsMessage?.flags.has('\\Seen')).toBe(false)
  })

  it('skips operations when the source folder is gone on the server', async () => {
    seedEmail(store, 'g', 5, 'Gone')
    await expect(syncer.mirrorActions([{ ids: ['g'], action: 'read' }])).resolves.toBeUndefined()
    expect(client.flagOps).toEqual([])
    expect(client.selected).toBeNull()
  })

  it('ignores ids with no stored UID (e.g. seeded mail)', async () => {
    await syncer.mirrorActions([{ ids: ['nope'], action: 'read' }])
    expect(client.flagOps).toEqual([])
    expect(client.moves).toEqual([])
    expect(client.selected).toBeNull()
  })

  it('survives a per-message failure and continues the batch', async () => {
    client.failFlagAdds = 1 // the first flag op throws
    await expect(
      syncer.mirrorActions([
        { ids: ['a'], action: 'read' },
        { ids: ['b'], action: 'read' },
      ]),
    ).resolves.toBeUndefined()
    const inbox = client.mailboxes.get('INBOX')!
    expect(inbox.messages.get(10)?.flags.has('\\Seen')).toBe(false) // a failed
    expect(inbox.messages.get(20)?.flags.has('\\Seen')).toBe(true) // b still applied
  })

  it('creates a missing target folder and retries the move', async () => {
    await syncer.mirrorActions([{ ids: ['a'], action: 'move', folder: 'NewBox' }])
    expect(client.created).toEqual(['NewBox'])
    expect(client.moves).toHaveLength(1)
    expect(client.moves[0].to).toBe('NewBox')
    const dest = client.mailboxes.get('NewBox')!
    expect(dest.messages.has(client.moves[0].newUid)).toBe(true)
  })

  it('moves re-UID the message in the destination mailbox', async () => {
    await syncer.mirrorActions([{ ids: ['a'], action: 'archive' }])
    const moved = client.moves[0]
    expect(moved.uid).toBe(10) // the uid in the source mailbox
    const dest = client.mailboxes.get(moved.to)!
    expect(moved.newUid).toBe(1) // fresh uid in the (empty) destination
    expect(dest.messages.has(1)).toBe(true)
    expect(client.mailboxes.get('INBOX')?.messages.has(10)).toBe(false)
  })

  it('uses the provided targets map instead of the store lookup', async () => {
    // H1c scenario: the store row is about to change (e.g. a delete moves it
    // to Trash), so the caller resolves targets first and passes them in.
    const targets = new Map<string, MirrorTarget>([['a', { uid: 10, folder: 'INBOX' }]])
    // Corrupt the stored state to prove the passed map wins:
    store.applyActions([{ ids: ['a'], action: 'move', folder: 'Somewhere' }])
    await syncer.mirrorActions([{ ids: ['a'], action: 'read' }], targets)
    expect(client.flagOps).toContain('add INBOX:10 \\Seen')
    expect(client.flagOps).not.toContain('Somewhere')
  })

  it('move without a folder does nothing', async () => {
    await syncer.mirrorActions([{ ids: ['a'], action: 'move' }])
    expect(client.moves).toEqual([])
    expect(client.flagOps).toEqual([])
  })
})
