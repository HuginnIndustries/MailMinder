/**
 * Registers MailMinder's OpenAI-compatible adapter with the LLM runtime.
 *
 * @module @mailminder/agent-core/llm/plugin
 */

import type { Context } from '@deepseek-ai/cordis'
import { OpenAiCompatibleAdapter, type OpenAiAdapterRoute } from './adapter.ts'

/** Adapter plugin config: the provider routes to register. */
export interface OpenAiAdapterPluginConfig {
  routes: readonly OpenAiAdapterRoute[]
}

/** Cordis plugin: mounts the OpenAI-compatible adapter on the `llm` service. */
export const openAiAdapterPlugin = {
  name: 'mailminder-openai-adapter',
  inject: ['llm'] as const,
  apply(ctx: Context, config: OpenAiAdapterPluginConfig): void {
    if (config.routes.length === 0) throw new Error('openAiAdapterPlugin: at least one route is required')
    const adapter = new OpenAiCompatibleAdapter(config.routes)
    ctx.llm.registerAdapter(config.routes.map(route => route.provider), adapter)
  },
}
