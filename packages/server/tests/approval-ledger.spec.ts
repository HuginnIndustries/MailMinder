/**
 * Approval ledger tests (Phase 0, review finding R1): the one-shot property
 * of the approval gate. A decision is only ever accepted for a callId
 * announced to the same session, and the announcement is dropped the moment
 * the question settles — so unannounced callIds 409 with nothing stored,
 * the announced-not-yet-registered race still resolves, and a recycled
 * callId can never be auto-approved by a stale decision.
 */

import { describe, expect, it } from 'vitest'
import { ApprovalLedger } from '../src/approval-ledger.ts'

/** Did the promise settle within `ms`? (True = settled in time.) */
async function settledWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  return Promise.race([
    p.then(() => true),
    new Promise<boolean>(resolve => setTimeout(() => resolve(false), ms)),
  ])
}

describe('ApprovalLedger', () => {
  it('rejects an unannounced callId and stores nothing (R1)', async () => {
    const ledger = new ApprovalLedger()
    // A POST for a callId no question was ever announced with.
    expect(ledger.resolve('s1', 'ghost', 'allowed-once')).toBe(false)

    // Nothing was stored: when a question with that id is later announced
    // and held, it must WAIT for a real decision instead of resolving with
    // the earlier 'allowed-once'.
    ledger.announce('s1', 'ghost')
    const held = ledger.hold('s1', 'ghost')
    expect(await settledWithin(held, 30)).toBe(false)
    expect(ledger.resolve('s1', 'ghost', 'rejected')).toBe(true)
    expect(await held).toBe('rejected')
  })

  it('still resolves the announced-but-not-yet-registered race (R1)', async () => {
    const ledger = new ApprovalLedger()
    ledger.announce('s1', 'c1')
    // The client's POST lands after `approval/asked` but before the answerer
    // registers its pending entry.
    expect(ledger.resolve('s1', 'c1', 'allowed-once')).toBe(true)
    // The early decision is consumed the moment the question opens.
    expect(await ledger.hold('s1', 'c1')).toBe('allowed-once')
    // The question is settled: a duplicate POST for the same call is
    // rejected (one-shot).
    expect(ledger.resolve('s1', 'c1', 'rejected')).toBe(false)
  })

  it('a recycled callId after its question was answered must NOT auto-approve (R1)', async () => {
    const ledger = new ApprovalLedger()
    // First question with call_1: asked, answered.
    ledger.announce('s1', 'call_1')
    const first = ledger.hold('s1', 'call_1')
    expect(ledger.resolve('s1', 'call_1', 'rejected')).toBe(true)
    expect(await first).toBe('rejected')

    // Stale duplicate POST after the answer: rejected, nothing stored.
    expect(ledger.resolve('s1', 'call_1', 'allowed-once')).toBe(false)

    // A backend reusing the id asks again: a NEW question on a clean slate.
    ledger.announce('s1', 'call_1')
    const second = ledger.hold('s1', 'call_1')
    // It must not auto-approve with the stale 'allowed-once' decision.
    const autoApproved = await Promise.race([
      second.then(outcome => outcome === 'allowed-once'),
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), 30)),
    ])
    expect(autoApproved).toBe(false)
    // A fresh explicit decision for the new question is accepted.
    expect(ledger.resolve('s1', 'call_1', 'allowed-once')).toBe(true)
    expect(await second).toBe('allowed-once')
  })

  it('drops an early decision older than the TTL', async () => {
    const ledger = new ApprovalLedger({ earlyTtlMs: 20 })
    ledger.announce('s1', 'c1')
    expect(ledger.resolve('s1', 'c1', 'allowed-once')).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 30))
    const held = ledger.hold('s1', 'c1')
    // Expired: the question waits for a real decision instead.
    expect(await settledWithin(held, 30)).toBe(false)
    ledger.cancelSession('s1')
  })

  it('auto-denies a held question with no decision after the grace window', async () => {
    const ledger = new ApprovalLedger({ holdTimeoutMs: 25 })
    ledger.announce('s1', 'c1')
    const held = ledger.hold('s1', 'c1')
    expect(await held).toBe('rejected')
    // Settled: the announcement is dropped.
    expect(ledger.resolve('s1', 'c1', 'allowed-once')).toBe(false)
  })

  it('settles a held question as cancelled on signal abort', async () => {
    const ledger = new ApprovalLedger()
    const controller = new AbortController()
    ledger.announce('s1', 'c1')
    const held = ledger.hold('s1', 'c1', controller.signal)
    controller.abort()
    expect(await held).toBe('cancelled')
    // Settled: the announcement is dropped.
    expect(ledger.resolve('s1', 'c1', 'allowed-once')).toBe(false)
  })

  it('cancelSession settles open questions and clears announcement state', async () => {
    const ledger = new ApprovalLedger()
    ledger.announce('s1', 'c1')
    const held = ledger.hold('s1', 'c1')
    ledger.cancelSession('s1')
    expect(await held).toBe('cancelled')
    expect(ledger.resolve('s1', 'c1', 'allowed-once')).toBe(false)
  })

  it('ignores decisions from a different session for the same callId', async () => {
    const ledger = new ApprovalLedger()
    ledger.announce('s1', 'c1')
    const held = ledger.hold('s1', 'c1')
    expect(ledger.resolve('s2', 'c1', 'allowed-once')).toBe(false)
    expect(ledger.resolve('s1', 'c1', 'rejected')).toBe(true)
    expect(await held).toBe('rejected')
  })

  it('forfeit drops announcement state for a question the runtime refused to hold', () => {
    const ledger = new ApprovalLedger()
    ledger.announce('s1', 'c1')
    ledger.forfeit('s1', 'c1')
    // The question settled fail-closed upstream: no later decision applies.
    expect(ledger.resolve('s1', 'c1', 'allowed-once')).toBe(false)
  })
})
