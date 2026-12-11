/**
 * IMAP synchronization for the MailMinder server. Pulls new messages into the
 * local SQLite store (parsing with mailparser) and mirrors state actions
 * (flags, moves, deletes) back to the mailbox. Every network operation is
 * defensive: a failure in one folder or one message never aborts the rest,
 * and the local store remains authoritative.
 *
 * @module @mailminder/server/imap
 */

import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import type { MailAction, MailAttachment } from '@mailminder/shared'
import type { Store } from './store.ts'

/** Connection settings as stored in the settings table. */
export interface ImapConfig {
  host: string
  port: number
  /** implicit TLS (993), STARTTLS (143), or plain (local test servers). */
  tls: 'implicit' | 'starttls' | 'none'
  user: string
  pass: string
  folders: string[]
}

/** A resolved mirror target. A UID is only valid inside the folder it was synced from. */
export interface MirrorTarget {
  uid: number
  folder: string
}

/** The action-mirroring half of the IMAP connection, as seen by the backend. */
export interface ImapActions {
  /**
   * Mirror batched local actions onto the mailbox.
   * @param actions - the actions to mirror.
   * @param targets - id → {uid, folder} map. Resolve it *before* the local
   *   state change lands (a local delete drops the stored UID), or omit it
   *   to look the UIDs up in the store.
   */
  mirrorActions(actions: readonly MailAction[], targets?: ReadonlyMap<string, MirrorTarget>): Promise<void>
}

/** One folder's sync outcome. */
export interface FolderSyncResult {
  folder: string
  fetched: number
  stored: number
  /** Messages fetched but not stored (parse failure). */
  parseFailures: number
  error: string | null
}

/** The outcome of one sync pass. */
export interface SyncResult {
  folders: FolderSyncResult[]
  newMessages: number
  durationMs: number
}

/**
 * One IMAP connection. Not thread-safe by design: the server funnels all
 * mailbox operations through this instance.
 */
export class ImapSyncer implements ImapActions {
  private client: ImapFlow | null = null
  config: ImapConfig | null = null
  private store: Store
  /** Cached mailbox list from the current connection (special-use lookup). */
  private mailboxList: Array<{ path: string; specialUse?: string }> | null = null

  constructor(store: Store) {
    this.store = store
  }

  /** Connect (or reconnect) with the given settings. */
  async connect(config: ImapConfig): Promise<void> {
    await this.disconnect()
    const client = new ImapFlow({
      host: config.host,
      port: config.port,
      secure: config.tls === 'implicit',
      doSTARTTLS: config.tls === 'starttls' ? true : undefined,
      auth: { user: config.user, pass: config.pass },
      logger: false,
      emitLogs: false,
      disableAutoIdle: true,
    })
    await client.connect()
    this.client = client
    this.config = config
    this.mailboxList = null
  }

  /** True while a live connection exists. */
  get connected(): boolean {
    return this.client !== null
  }

  /** Disconnect and release the connection. */
  async disconnect(): Promise<void> {
    const client = this.client
    this.client = null
    this.config = null
    this.mailboxList = null
    if (client !== null) {
      try {
        await client.logout()
      } catch {
        client.close()
      }
    }
  }

  /**
   * Synchronize the configured folders: first sync fetches the newest
   * `limit` messages per folder, later syncs fetch only new UIDs.
   */
  async sync(store: Store, limit: number, onProgress?: (message: string) => void): Promise<SyncResult> {
    const client = this.client
    const config = this.config
    if (client === null || config === null || config.host === '') {
      throw new Error('IMAP is not configured')
    }
    const started = Date.now()
    const state = store.syncState()
    const results: FolderSyncResult[] = []
    for (const folder of config.folders) {
      const result: FolderSyncResult = { folder, fetched: 0, stored: 0, parseFailures: 0, error: null }
      try {
        onProgress?.(`syncing ${folder}`)
        const box = await client.mailboxOpen(folder)
        const lastUid = state[folder] ?? 0
        const maxUid = box.uidNext > 0 ? box.uidNext - 1 : 0
        let sequence: string | null = null
        if (maxUid > 0) {
          if (lastUid > 0) {
            sequence = lastUid >= maxUid ? null : `UID ${lastUid + 1}:${maxUid}`
          } else {
            const first = Math.max(1, maxUid - limit + 1)
            sequence = `UID ${first}:${maxUid}`
          }
        }
        if (sequence !== null) {
          const cursor = client.fetch(sequence, { uid: true, flags: true, envelope: true, source: true })
          let highestSeen = lastUid
          for await (const message of cursor) {
            result.fetched += 1
            if (message.uid > 0) highestSeen = Math.max(highestSeen, message.uid)
            const stored = await this.storeMessage(store, folder, message)
            if (stored !== null) {
              result.stored += 1
            } else {
              result.parseFailures += 1
            }
          }
          // Advance the cursor to the highest UID we actually saw, even for
          // messages that failed to parse — otherwise the same unparseable
          // message is re-fetched (and re-failed) on every sync.
          if (highestSeen > lastUid) store.setSyncState(folder, highestSeen)
        }
      } catch (error) {
        result.error = error instanceof Error ? error.message : String(error)
      }
      results.push(result)
      try {
        await client.mailboxClose()
      } catch {
        // folder may already be closed
      }
    }
    return {
      folders: results,
      newMessages: results.reduce((sum, r) => sum + r.stored, 0),
      durationMs: Date.now() - started,
    }
  }

  /** Parse one fetched message and upsert it into the store. Returns the id. */
  private async storeMessage(
    store: Store,
    folder: string,
    message: {
      uid: number
      flags?: Set<string>
      envelope?: {
        from?: Array<{ name?: string; address?: string }>
        to?: Array<{ name?: string; address?: string }>
        subject?: string
        date?: Date | string
        messageId?: string
        inReplyTo?: string
      }
      source?: Buffer
    },
  ): Promise<string | null> {
    try {
      const parsed = message.source !== undefined ? await simpleParser(message.source) : null
      const flags = message.flags ?? new Set<string>()
      const envelope = message.envelope ?? {}
      const from = envelope.from?.[0]
      const sender = from?.address ?? parsed?.from?.value?.[0]?.address ?? 'unknown'
      const senderName = from?.name ?? parsed?.from?.value?.[0]?.name ?? null
      const subject = envelope.subject ?? parsed?.subject ?? '(no subject)'
      const date = envelope.date ?? parsed?.date ?? new Date()
      const receivedAt = new Date(date).toISOString()
      const messageId = envelope.messageId ?? parsed?.messageId ?? null
      const inReplyTo = envelope.inReplyTo ?? null
      const parsedTo = parsed?.to === undefined ? [] : (Array.isArray(parsed.to) ? parsed.to : [parsed.to]).flatMap(a => a.value)
      const to = (envelope.to ?? parsedTo).map(v => v.address ?? '').join(', ')
      const bodyText = parsed?.text ?? ''
      const bodyHtml = typeof parsed?.html === 'string' ? parsed.html : null
      const snippet = (bodyText ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
      const attachments: MailAttachment[] = (parsed?.attachments ?? []).map(a => ({
        filename: a.filename ?? 'attachment',
        size: a.size ?? (a.content ? a.content.length : 0),
        contentType: a.contentType ?? 'application/octet-stream',
      }))
      const id = messageId !== null && messageId !== '' ? `e_${hashId(messageId)}` : `e_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
      store.upsertEmail({
        id,
        messageId,
        folder,
        inReplyTo,
        subject,
        sender,
        senderName,
        recipient: to,
        snippet,
        bodyText,
        bodyHtml,
        attachments,
        receivedAt,
        unread: !flags.has('\\Seen'),
        flagged: flags.has('\\Flagged'),
        category: null,
        uid: message.uid,
      })
      // Sync fact (WI2): record where the server actually had the message so
      // mirror targets track server-side moves. Never done for local actions.
      if (message.uid > 0) store.recordLocation(id, folder, message.uid)
      return id
    } catch {
      return null
    }
  }

  /**
   * Mirror batched local actions onto the mailbox. UIDs are only valid inside
   * the mailbox they were synced from, so operations are grouped by the
   * message's stored folder and each folder is selected (mailboxOpen) before
   * its operations run. Failures are best-effort: the local state was already
   * applied by the caller.
   */
  async mirrorActions(actions: readonly MailAction[], targets?: ReadonlyMap<string, MirrorTarget>): Promise<void> {
    const client = this.client
    if (client === null || actions.length === 0) return
    const map = targets ?? this.store.targetsFor([...new Set(actions.flatMap(a => a.ids))])

    // folder → list of (uid, op). `op` is the resolved mailbox operation.
    const byFolder = new Map<string, Array<{ uid: number; op: () => Promise<unknown> }>>()
    const push = (folder: string, uid: number, op: () => Promise<unknown>): void => {
      let list = byFolder.get(folder)
      if (list === undefined) {
        list = []
        byFolder.set(folder, list)
      }
      list.push({ uid, op })
    }

    for (const action of actions) {
      for (const id of action.ids) {
        const target = map.get(id)
        if (target === undefined) continue
        const { uid, folder } = target
        switch (action.action) {
          case 'read':
            push(folder, uid, () => client.messageFlagsAdd(`UID ${uid}`, ['\\Seen'], { uid: true }))
            break
          case 'unread':
            push(folder, uid, () => client.messageFlagsRemove(`UID ${uid}`, ['\\Seen'], { uid: true }))
            break
          case 'flag':
            push(folder, uid, () => client.messageFlagsAdd(`UID ${uid}`, ['\\Flagged'], { uid: true }))
            break
          case 'unflag':
            push(folder, uid, () => client.messageFlagsRemove(`UID ${uid}`, ['\\Flagged'], { uid: true }))
            break
          case 'archive':
            push(folder, uid, () => this.move(client, uid, 'Archive'))
            break
          case 'delete':
            push(folder, uid, async () => this.move(client, uid, await this.trashFolder(client)))
            break
          case 'move':
            if (action.folder !== undefined) push(folder, uid, () => this.move(client, uid, action.folder!))
            break
        }
      }
    }

    for (const [folder, ops] of byFolder) {
      try {
        await client.mailboxOpen(folder)
      } catch {
        continue // folder gone or unreachable — skip its operations
      }
      try {
        for (const { op } of ops) {
          try {
            await op()
          } catch {
            // best-effort mirror; local state already applied
          }
        }
      } finally {
        try {
          await client.mailboxClose()
        } catch {
          // folder may already be closed
        }
      }
    }
  }

  private async move(client: ImapFlow, uid: number, target: string): Promise<void> {
    try {
      await client.messageMove(`UID ${uid}`, target, { uid: true })
    } catch {
      // the target folder may not exist yet
      await client.mailboxCreate(target)
      await client.messageMove(`UID ${uid}`, target, { uid: true })
    }
  }

  /**
   * Resolve the real trash mailbox path from the server's special-use
   * attributes (imapflow `list()`), falling back to the conventional `Trash`
   * name. Never hardcodes a special-use attribute string as a path.
   */
  private async trashFolder(client: ImapFlow): Promise<string> {
    if (this.mailboxList === null) {
      try {
        const listed = await client.list()
        this.mailboxList = listed.map(m => ({ path: m.path, specialUse: m.specialUse }))
      } catch {
        this.mailboxList = []
      }
    }
    const TRASH_ATTRIBUTE = '\\Trash'
    const match = this.mailboxList.find(m => m.specialUse === TRASH_ATTRIBUTE)
    return match?.path ?? 'Trash'
  }
}

/** Stable id from a message-id header. */
export function hashId(messageId: string): string {
  // FNV-1a, 32-bit × 2, base36 — good enough for local id uniqueness.
  let h1 = 0x811c9dc5
  let h2 = 0xcbf29ce4
  for (let i = 0; i < messageId.length; i++) {
    const c = messageId.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ c, 0x01000197) >>> 0
  }
  return (h1.toString(36) + h2.toString(36)).slice(0, 16)
}
