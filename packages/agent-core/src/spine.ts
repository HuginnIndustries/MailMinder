/**
 * The MailMinder agent spine: one cordis plugin that brings up the full
 * vendored DeepSeek Harness core — LLM runtime, session store, system prompt,
 * tool runtime, agent loop, JSONL session persistence — plus MailMinder's
 * OpenAI-compatible adapter and mail tools.
 *
 * Composition follows the harness agent-spine-demo bundle, trimmed to what a
 * self-hosted mail agent needs (no bash, skills, goals, or jobs).
 *
 * @module @mailminder/agent-core/spine
 */

import type { Context } from '@deepseek-ai/cordis'
import InvariantRegistry, { type Config as InvariantConfig } from '@deepseek-ai/dsh-invariants'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session'
import JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionTitleService, { type Config as SessionTitleConfig } from '@deepseek-ai/dsh-session-title'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import UserApproval from '@deepseek-ai/dsh-user-approval'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import * as sessionInvariant from '@deepseek-ai/dsh-session/invariant'
import * as agentInvariant from '@deepseek-ai/dsh-agent/invariant'
import * as scopeInvariant from '@deepseek-ai/dsh-scope/invariant'
import * as agentLoopInvariant from '@deepseek-ai/dsh-agent-loop/invariant'
import * as llmRetry from '@deepseek-ai/dsh-llm-retry'
import { openAiAdapterPlugin, type OpenAiAdapterPluginConfig } from './llm/plugin.ts'
import { mailToolsPlugin } from './tools.ts'
import { MAILMINDER_PERSONA, MAILMINDER_TOOL_ORDER } from './persona.ts'
import type { MailBackend } from './mail-backend.ts'

/** Fallback session-title policy for the mail agent. */
export const DEFAULT_SESSION_TITLE_CONFIG: SessionTitleConfig = {
  fallbackMaxWords: 6,
  fallbackMaxBytes: 60,
  maxTitleBytes: 100,
}

/** The complete spine config. */
export interface MailSpineConfig {
  /** OpenAI-compatible provider routes (the LLM adapter). */
  adapter: OpenAiAdapterPluginConfig
  /** The mail backend the tools operate on. */
  mail: MailBackend
  /**
   * Directory for the JSONL session log; agent conversations are reloaded from
   * it on restart. Omit for an in-memory-only session store.
   */
  sessionLogDir?: string
  /** Persona override (defaults to the MailMinder persona). */
  persona?: string
  /** Session-title policy override. */
  sessionTitle?: SessionTitleConfig
  /** Maximum parallel-safe tool calls per agent step (default 1: serial). */
  maxParallelToolCalls?: number
  /** Global enablement and package filters for invariant companions (default: enabled). */
  invariants?: InvariantConfig
}

/**
 * Cordis plugin that composes the MailMinder agent spine.
 *
 * Usage:
 * ```ts
 * const ctx = new Context()
 * await ctx.plugin(mailSpine, config)
 * await new Promise(r => setTimeout(r, 50)) // let the child fibers settle
 * const handle = await ctx.agents.create({ sessionId, meta: { cwd }, agentOptions })
 * handle.agent.followup(createUserMessage({ content, source: { kind: 'user' } }))
 * await handle.agent.whenIdle()
 * ```
 */
export const mailSpine = {
  name: 'mailminder-spine',
  apply(ctx: Context, config: MailSpineConfig): void {
    // Core vocabulary and registries first.
    ctx.plugin(LlmRuntime)
    ctx.plugin(SessionStore)
    if (config.sessionLogDir !== undefined) {
      ctx.plugin(JsonlSessionPersistence, { root: config.sessionLogDir })
    }
    ctx.plugin(SessionTitleService, config.sessionTitle ?? DEFAULT_SESSION_TITLE_CONFIG)
    ctx.plugin(SystemPrompt, {
      includeHarnessIdentity: false,
      includeRuntimeContext: false,
      persona: config.persona ?? MAILMINDER_PERSONA,
      toolOrder: MAILMINDER_TOOL_ORDER,
    })
    ctx.plugin(ToolRuntime, {})
    // The user-approval seam: provides `ctx.get('approval')` so the tool
    // runtime can resolve the `ask` decisions the destructive-action gate in
    // mailToolsPlugin emits. Policy defaults to 'ask'; with no composed
    // answerer every ask fails closed (denied), which is the safe posture.
    ctx.plugin(UserApproval, {})
    ctx.plugin(AgentRegistry)
    ctx.plugin(llmRetry)
    ctx.plugin(InvariantRegistry, config.invariants ?? {})
    ctx.plugin(sessionInvariant)
    ctx.plugin(agentInvariant)
    ctx.plugin(scopeInvariant)
    ctx.plugin(agentLoopInvariant)
    ctx.plugin(AgentLoop, {
      agents: [],
      ...(config.maxParallelToolCalls !== undefined ? { maxParallelToolCalls: config.maxParallelToolCalls } : {}),
    })
    // MailMinder additions: provider adapter and mail tools.
    ctx.plugin(openAiAdapterPlugin, config.adapter)
    ctx.plugin(mailToolsPlugin, { backend: config.mail })
  },
}
