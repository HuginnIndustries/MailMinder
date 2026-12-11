/**
 * The agent session runtime: boots the MailMinder spine (vendored DeepSeek
 * Harness core) once per process and manages named agent sessions on top of
 * it. Each session is one cordis AgentHandle; turns stream session events to
 * per-session listeners, which the HTTP layer maps onto SSE.
 *
 * @module @mailminder/server/agent-runtime
 */

import { Context } from '@deepseek-ai/cordis'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval/types'
import { mailSpine, type MailSpineConfig } from '@mailminder/agent-core'
import type { MailBackend } from '@mailminder/agent-core'
import { ApprovalLedger } from './approval-ledger.ts'
import type { LlmRoute } from './config.ts'

/** One event pushed to SSE listeners, already shaped for the client. */
export type AgentSseEvent =
  | { type: 'start' }
  | { type: 'text'; text: string }
  | { type: 'message'; text: string }
  | { type: 'tool-call'; callId: string; name: string; arguments: string }
  | { type: 'tool-result'; callId: string; isError: boolean; text: string }
  | { type: 'approval-request'; callId: string; toolName: string; reason: string }
  | { type: 'turn-end'; reason: string }
  | { type: 'error'; message: string }

type Listener = (event: AgentSseEvent) => void

interface ManagedSession {
  handle: AgentHandle
  running: boolean
}

/** Everything the runtime needs to boot. */
export interface AgentRuntimeConfig {
  backend: MailBackend
  routes: LlmRoute[]
  sessionLogDir: string
  dshHome: string
  dshAgentsHome: string
  cwd: string
}

const MAX_TOOL_RESULT_CHARS = 4000

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** Extract the text content of an assistant message. */
function assistantText(content: Array<{ type: string; text?: string }>): string {
  return content.filter(b => b.type === 'text').map(b => b.text ?? '').join('')
}

/**
 * Map one session event onto client-visible SSE events (empty when hidden).
 * Pure on purpose: the SSE bridge's event shapes are testable without booting
 * the spine.
 */
export function mapAgentEvent(event: SessionEvent): AgentSseEvent[] {
  switch (event.type) {
    case 'turn/start':
      return [{ type: 'start' }]
    case 'assistant/chunk': {
      const chunk = event.data.chunk
      if (chunk.type === 'text-delta') return [{ type: 'text', text: chunk.text }]
      return []
    }
    case 'assistant/message':
      return [{ type: 'message', text: assistantText(event.data.message.content as Array<{ type: string; text?: string }>) }]
    case 'tool/call':
      return [{ type: 'tool-call', callId: String(event.data.callId), name: event.data.name, arguments: event.data.arguments }]
    case 'tool/result': {
      const message = event.data.message
      const block = message.content[0]
      const text = (block?.content ?? [])
        .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
        .map(b => b.text)
        .join('')
      return [{
        type: 'tool-result',
        callId: String(message.source.callId),
        isError: Boolean(event.data.error) || Boolean(block?.isError),
        text: clip(text, MAX_TOOL_RESULT_CHARS),
      }]
    }
    // The approval seam's audit event: the gate asked, and the answerer
    // (registered in AgentRuntime.boot) is now holding the tool call for a
    // decision. `callId` pairs this with the tool-call row the client
    // already shows.
    case 'approval/asked':
      return [{
        type: 'approval-request',
        callId: String(event.data.callId ?? ''),
        toolName: event.data.toolName,
        reason: event.data.reason ?? '',
      }]
    case 'turn/end': {
      const reason = event.data.reason
      const out: AgentSseEvent[] = []
      if (reason.kind === 'error') {
        out.push({ type: 'error', message: reason.error.message })
      }
      out.push({ type: 'turn-end', reason: reason.kind })
      return out
    }
    default:
      return []
  }
}

/**
 * Boots and owns the agent spine for the life of the process.
 */
export class AgentRuntime {
  private ctx: Context | null = null
  private routes: LlmRoute[] = []
  private cwd = process.cwd()
  private sessions = new Map<string, ManagedSession>()
  private listeners = new Map<string, Set<Listener>>()
  private offEvents: (() => void) | null = null
  private offApproval: (() => void) | null = null
  /**
   * Approval question lifecycle (announced / pending / early decisions, R1).
   * Standalone so its one-shot property is unit-tested without the spine.
   */
  private approvals = new ApprovalLedger()

  /** Boot the spine. Fails fast when no LLM route is configured. */
  async boot(config: AgentRuntimeConfig): Promise<void> {
    if (config.routes.length === 0) throw new Error('no LLM route configured')
    this.routes = config.routes
    this.cwd = config.cwd

    // The spine's settings/persistence services resolve their homes from env.
    process.env.DSH_HOME = config.dshHome
    process.env.DSH_AGENTS_HOME = config.dshAgentsHome

    const ctx = new Context()
    const spineConfig: MailSpineConfig = {
      adapter: { routes: config.routes.map(r => ({
        provider: r.provider,
        baseURL: r.baseURL,
        apiKey: r.apiKey,
        displayName: r.displayName,
        ...(r.contextWindow !== undefined ? { contextWindow: r.contextWindow } : {}),
      })) },
      mail: config.backend,
      sessionLogDir: config.sessionLogDir,
    }
    await ctx.plugin(mailSpine, spineConfig)
    // Plugin settle: `ctx.plugin()` resolves when the plugin's apply()
    // returns, but the fibers it spawns (tool registries, session services)
    // finish mounting asynchronously. A hand-built plugin tree (no Loader)
    // has no public settled-await to hang on, so we wait a short fixed
    // window before the first turn — the same settle pattern the upstream
    // agent-spine-demo uses. The first turn failing with a missing fiber
    // would be a bug in the spine, not a timing issue: everything the
    // mailbox tools and session service need is mounted synchronously in
    // apply(), which `ctx.plugin()` already awaited.
    await new Promise(resolve => setTimeout(resolve, 100))
    this.ctx = ctx

    this.offEvents = ctx.on('session/event', (session, event) => {
      const id = String((session as { id: unknown }).id)
      if (event.type === 'approval/asked') {
        // Announce the question (R1): from this moment a client decision for
        // this callId is accepted on this session — until the question
        // settles. The append happens before the answerer dispatches, so the
        // early-decision race below is covered.
        const callId = String(event.data.callId ?? '')
        if (callId !== '') this.approvals.announce(id, callId)
      }
      const mapped = mapAgentEvent(event)
      if (mapped.length === 0) return
      const set = this.listeners.get(id)
      if (set === undefined) return
      for (const item of mapped) for (const listener of set) listener(item)
    })

    // The approval answerer: bridges the vendored user-approval seam to this
    // process's web client. The destructive-action gate in agent-core turns
    // delete/move batches into `ask`; the service then appends
    // `approval/asked` (streamed to the client by the fan-out above as an
    // approval-request event) and dispatches here. We hold the question until
    // the client POSTs its decision, and fall through (fail closed →
    // 'unavailable') when there is no managed session or no live SSE
    // listener left to prompt.
    this.offApproval = ctx.on('approval/request', (req, next) => {
      const callId = req.callId === undefined ? '' : String(req.callId)
      if (callId === '') return next()
      const sessionId = String(req.agent.id)
      if (this.sessions.get(sessionId) === undefined) {
        this.approvals.forfeit(sessionId, callId)
        return next()
      }
      const set = this.listeners.get(sessionId)
      if (set === undefined || set.size === 0) {
        // No one to prompt: the question settles fail-closed upstream, so
        // drop its approval state (a stashed decision must not outlive it).
        this.approvals.forfeit(sessionId, callId)
        return next()
      }
      return this.approvals.hold(sessionId, callId, req.signal)
    })
  }

  /** True when the session is known to this process. */
  hasSession(id: string): boolean {
    return this.sessions.has(id)
  }

  /**
   * Resolve one approval question with the client's decision. Returns true
   * when the decision was accepted — the question is open, or it was
   * announced to this session and its dispatch has not registered yet (early
   * race) — and false (→ 409, nothing stored) for a callId that was never
   * announced to this session or that has already settled.
   */
  resolveApproval(sessionId: string, callId: string, decision: 'allow' | 'deny'): boolean {
    if (this.sessions.get(sessionId) === undefined) return false
    const outcome: ApprovalOutcome = decision === 'allow' ? 'allowed-once' : 'rejected'
    return this.approvals.resolve(sessionId, callId, outcome)
  }

  /** The first (default) route, used for new sessions. */
  get defaultRoute(): LlmRoute | undefined {
    return this.routes[0]
  }

  private requireCtx(): Context {
    if (this.ctx === null) throw new Error('agent runtime is not booted')
    return this.ctx
  }

  /**
   * Create (or return) one session. The session id doubles as the harness
   * SessionId, so the JSONL log persists across restarts.
   */
  async createSession(id: string): Promise<void> {
    if (this.sessions.has(id)) return
    const ctx = this.requireCtx()
    const route = this.defaultRoute
    if (route === undefined) throw new Error('no LLM route configured')
    const handle = await ctx.agents.create({
      sessionId: SessionId(id),
      meta: { cwd: this.cwd },
      agentOptions: { provider: route.provider, model: route.model },
    })
    this.sessions.set(id, { handle, running: false })
  }

  /** All session ids known to this process, with running state. */
  listSessions(): Array<{ id: string; running: boolean }> {
    return [...this.sessions.entries()].map(([id, s]) => ({ id, running: s.running }))
  }

  /** Subscribe to one session's events. Returns an unsubscribe function. */
  subscribe(id: string, listener: Listener): () => void {
    let set = this.listeners.get(id)
    if (set === undefined) {
      set = new Set()
      this.listeners.set(id, set)
    }
    set.add(listener)
    return () => {
      set.delete(listener)
      if (set.size === 0) {
        this.listeners.delete(id)
        // Nobody left to prompt: settle this session's open approval
        // questions as cancelled so held tool calls fail closed instead of
        // hanging the turn (the client went away mid-ask).
        this.approvals.cancelSession(id)
      }
    }
  }

  /**
   * Run one user turn. Resolves when the agent is idle again; failures are
   * reported as an `error` event to subscribers and also rethrown so the
   * caller can log them.
   */
  async send(id: string, text: string): Promise<void> {
    const session = this.sessions.get(id)
    if (session === undefined) {
      await this.createSession(id)
    }
    const managed = this.sessions.get(id)
    if (managed === undefined) throw new Error(`session not found: ${id}`)
    if (managed.running) throw new Error(`session ${id} is already running`)
    managed.running = true
    const emit = (event: AgentSseEvent) => {
      const set = this.listeners.get(id)
      if (set !== undefined) for (const listener of set) listener(event)
    }
    try {
      managed.handle.agent.followup(createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: 'user' },
      }))
      await managed.handle.agent.whenIdle()
    } catch (error) {
      emit({ type: 'error', message: error instanceof Error ? error.message : String(error) })
      throw error
    } finally {
      managed.running = false
    }
  }

  /** Delete one session (disposes the handle; the JSONL log stays on disk). */
  async deleteSession(id: string): Promise<void> {
    const managed = this.sessions.get(id)
    if (managed === undefined) return
    this.sessions.delete(id)
    this.listeners.delete(id)
    this.approvals.cancelSession(id)
    await managed.handle.dispose()
  }

  /** Dispose every session. */
  async shutdown(): Promise<void> {
    for (const id of [...this.sessions.keys()]) {
      await this.deleteSession(id).catch(() => {})
    }
    this.offEvents?.()
    this.offEvents = null
    this.offApproval?.()
    this.offApproval = null
    this.ctx = null
  }
}
