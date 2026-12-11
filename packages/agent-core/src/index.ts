/**
 * @mailminder/agent-core — the MailMinder agent.
 *
 * Public API:
 * - {@link mailSpine}: the cordis plugin composing the vendored DeepSeek
 *   Harness core (LLM runtime, sessions, system prompt, tools, agent loop)
 *   with MailMinder's OpenAI-compatible adapter and mail tools.
 * - {@link MailBackend}: the data interface the server implements.
 * - {@link OpenAiAdapterRoute} / {@link OpenAiCompatibleAdapter}: the LLM
 *   transport for OpenAI-compatible endpoints (Ollama by default).
 * - {@link MAILMINDER_PERSONA} / {@link MAILMINDER_TOOL_ORDER}: persona and
 *   tool ordering.
 *
 * @module @mailminder/agent-core
 */

export { mailSpine, DEFAULT_SESSION_TITLE_CONFIG, type MailSpineConfig } from './spine.ts'
export { createMailTools, mailToolsPlugin } from './tools.ts'
export type { MailBackend } from './mail-backend.ts'
export { MAILMINDER_PERSONA, MAILMINDER_TOOL_ORDER } from './persona.ts'
export {
  OpenAiCompatibleAdapter,
  type OpenAiAdapterRoute,
} from './llm/adapter.ts'
export { openAiAdapterPlugin, type OpenAiAdapterPluginConfig } from './llm/plugin.ts'
export { serializeRequest } from './llm/serialize.ts'
export type { WireRequest, WireMessage } from './llm/wire.ts'
