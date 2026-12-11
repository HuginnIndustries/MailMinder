/**
 * Approval question bookkeeping for the SSE bridge (Phase 0, review finding
 * R1). Tracks which destructive-action questions were ANNOUNCED to which
 * sessions (via the `approval/asked` session event), which are held pending a
 * client decision, and which decisions arrived ahead of their dispatch.
 *
 * The one-shot property of the gate depends on this lifecycle:
 *  - a client decision is only ever accepted for a callId that was announced
 *    to the same session (unannounced callIds are rejected, nothing stored);
 *  - an announced marker is dropped the moment its question settles (answer,
 *    timeout, cancellation, or the runtime refusing to hold it), so a stale
 *    or duplicate POST for an answered question — including one whose callId
 *    is later RECYCLED for a new ask — can never auto-approve anything.
 *
 * Deliberately standalone (no Context) so the gate's one-shot property is
 * unit-testable without booting the spine.
 *
 * @module @mailminder/server/approval-ledger
 */

import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval/types'

/**
 * How long a client decision may sit ahead of its dispatch. The legitimate
 * race this covers is in-process (a POST landing between the `approval/asked`
 * append and the answerer registering its pending entry) and is sub-millisecond
 * in practice; the seconds-scale TTL is a safety margin, not a feature window
 * (R1: the former 5-minute TTL let stale decisions pre-approve future asks).
 */
export const EARLY_APPROVAL_TTL_MS = 5_000

/**
 * A held destructive-action question auto-denies after this long. Covers the
 * client that stays connected but never answers (frozen tab, dead Wi-Fi
 * without RST) so a turn can never hang on a missing decision.
 */
export const APPROVAL_TIMEOUT_MS = 120_000

export interface ApprovalLedgerOptions {
  /** Override the early-decision TTL (tests). */
  earlyTtlMs?: number
  /** Override the no-decision auto-deny window (tests). */
  holdTimeoutMs?: number
}

interface PendingEntry {
  session: string
  finish: (outcome: ApprovalOutcome) => void
}

interface EarlyEntry {
  session: string
  outcome: ApprovalOutcome
  at: number
}

export class ApprovalLedger {
  private readonly earlyTtlMs: number
  private readonly holdTimeoutMs: number
  /** sessionId → callIds with an OPEN (announced, not yet settled) question. */
  private announced = new Map<string, Set<string>>()
  /** In-flight questions: callId → owner session + resolver. */
  private pending = new Map<string, PendingEntry>()
  /** Decisions that beat their dispatch: callId → entry (TTL'd, lazy-purged). */
  private early = new Map<string, EarlyEntry>()

  constructor(options: ApprovalLedgerOptions = {}) {
    this.earlyTtlMs = options.earlyTtlMs ?? EARLY_APPROVAL_TTL_MS
    this.holdTimeoutMs = options.holdTimeoutMs ?? APPROVAL_TIMEOUT_MS
  }

  /**
   * Record a question announced via `approval/asked`. The marker stays until
   * the question settles, which bounds this map by the number of open
   * questions.
   */
  announce(sessionId: string, callId: string): void {
    let set = this.announced.get(sessionId)
    if (set === undefined) {
      set = new Set()
      this.announced.set(sessionId, set)
    }
    set.add(callId)
  }

  /**
   * Hold one question until a client decision arrives. Resolves 'rejected'
   * when no decision comes within the grace window and 'cancelled' on signal
   * abort. A fresh early decision that beat the dispatch (the in-process
   * race) is consumed immediately.
   */
  hold(sessionId: string, callId: string, signal?: AbortSignal): Promise<ApprovalOutcome> {
    this.purgeStaleEarly()
    const early = this.early.get(callId)
    if (early !== undefined) {
      this.early.delete(callId)
      if (early.session === sessionId && Date.now() - early.at <= this.earlyTtlMs) {
        // The question is decided by that early outcome; close the marker so
        // a late duplicate POST for the same callId is rejected, and a
        // recycled callId starts from a clean slate.
        this.dropAnnounced(sessionId, callId)
        return Promise.resolve(early.outcome)
      }
      // Stale (expired or other session): fall through to a fresh hold.
    }
    return new Promise<ApprovalOutcome>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (outcome: ApprovalOutcome): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        this.pending.delete(callId)
        this.dropAnnounced(sessionId, callId)
        resolve(outcome)
      }
      this.pending.set(callId, { session: sessionId, finish })
      // A connected-but-silent client must not hang the turn: auto-deny
      // after the grace window. (Fail closed, per the approval posture.)
      timer = setTimeout(() => finish('rejected'), this.holdTimeoutMs)
      timer.unref?.()
      // Turn-level cancellation (signal abort) settles the question as a
      // cancellation; the service races the same signal and discards a late
      // answer, so resolving here is safe either way.
      if (signal !== undefined) {
        const onAbort = (): void => finish('cancelled')
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
    })
  }

  /**
   * Register a client decision for one question. Returns true when the
   * decision was accepted: the question is open (held), or it was announced
   * to THIS session and its dispatch has not registered yet (early race,
   * stashed with a TTL). Returns false — the endpoint answers 409 and
   * stores NOTHING — for a callId that was never announced to this session,
   * for a question that already settled, or for one announced to a
   * different session.
   */
  resolve(sessionId: string, callId: string, outcome: ApprovalOutcome): boolean {
    this.purgeStaleEarly()
    const pending = this.pending.get(callId)
    if (pending !== undefined) {
      if (pending.session !== sessionId) return false
      pending.finish(outcome)
      return true
    }
    const set = this.announced.get(sessionId)
    if (set === undefined || !set.has(callId)) return false
    this.early.set(callId, { session: sessionId, outcome, at: Date.now() })
    return true
  }

  /**
   * A question the runtime refused to hold (unknown session or no live SSE
   * listener) is settled fail-closed upstream as 'unavailable': drop its
   * announcement and any stashed early decision so neither can affect a
   * later ask that reuses the callId.
   */
  forfeit(sessionId: string, callId: string): void {
    this.dropAnnounced(sessionId, callId)
    this.early.delete(callId)
  }

  /**
   * Settle every open question of one session (the channel is gone → fail
   * closed) and clear its announcement/early state.
   */
  cancelSession(sessionId: string): void {
    for (const [callId, entry] of this.pending) {
      if (entry.session !== sessionId) continue
      this.pending.delete(callId)
      entry.finish('cancelled')
    }
    for (const [callId, entry] of this.early) {
      if (entry.session === sessionId) this.early.delete(callId)
    }
    this.announced.delete(sessionId)
  }

  /** Drop the announcement marker for one settled question. */
  private dropAnnounced(sessionId: string, callId: string): void {
    const set = this.announced.get(sessionId)
    if (set === undefined) return
    set.delete(callId)
    if (set.size === 0) this.announced.delete(sessionId)
  }

  /**
   * Lazily drop early decisions past their TTL. This bounds the map even if
   * a question is never held (its early entry is then only removed here or
   * by forfeit/cancelSession).
   */
  private purgeStaleEarly(): void {
    const now = Date.now()
    for (const [callId, entry] of this.early) {
      if (now - entry.at > this.earlyTtlMs) this.early.delete(callId)
    }
  }
}
