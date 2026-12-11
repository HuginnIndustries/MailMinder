import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { mapAgentEvent } from '../src/agent-runtime.ts'

/**
 * The SSE bridge's event shapes, tested without booting the spine. The
 * approval-request case is the FU3 surface: `approval/asked` (an audit event
 * the user-approval service appends before dispatching the question) must
 * reach the client as a prompt.
 */
describe('mapAgentEvent (SSE bridge)', () => {
  it('maps approval/asked to an approval-request carrying the tool call id', () => {
    const event = {
      type: 'approval/asked',
      data: {
        id: 'appr_1',
        toolName: 'apply_email_actions',
        callId: 'call_9',
        reason: 'Apply destructive mail action(s) [delete] to 2 message(s)',
      },
    } as unknown as SessionEvent

    expect(mapAgentEvent(event)).toEqual([{
      type: 'approval-request',
      callId: 'call_9',
      toolName: 'apply_email_actions',
      reason: 'Apply destructive mail action(s) [delete] to 2 message(s)',
    }])
  })

  it('maps approval/asked without a callId to an empty callId (no crash)', () => {
    const event = {
      type: 'approval/asked',
      data: { id: 'appr_2', toolName: 'apply_email_actions' },
    } as unknown as SessionEvent

    expect(mapAgentEvent(event)).toEqual([{
      type: 'approval-request',
      callId: '',
      toolName: 'apply_email_actions',
      reason: '',
    }])
  })

  it('still maps the core turn events', () => {
    expect(mapAgentEvent({ type: 'turn/start', data: {} } as unknown as SessionEvent))
      .toEqual([{ type: 'start' }])

    expect(mapAgentEvent({
      type: 'assistant/chunk',
      data: { chunk: { type: 'text-delta', text: 'hi' } },
    } as unknown as SessionEvent)).toEqual([{ type: 'text', text: 'hi' }])

    expect(mapAgentEvent({
      type: 'turn/end',
      data: { reason: { kind: 'completed' } },
    } as unknown as SessionEvent)).toEqual([{ type: 'turn-end', reason: 'completed' }])

    expect(mapAgentEvent({
      type: 'turn/end',
      data: { reason: { kind: 'error', error: new Error('boom') } },
    } as unknown as SessionEvent)).toEqual([
      { type: 'error', message: 'boom' },
      { type: 'turn-end', reason: 'error' },
    ])
  })
})
