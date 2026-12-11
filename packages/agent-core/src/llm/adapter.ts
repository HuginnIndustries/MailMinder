/**
 * MailMinder's LLM adapter for OpenAI-compatible endpoints: Ollama by
 * default, any server speaking `POST /chat/completions` with SSE streaming
 * (OpenAI, vLLM, LM Studio, …). Transport only — the wire framing and chunk
 * translation reuse the vendored DeepSeek Harness protocol modules.
 *
 * @module @mailminder/agent-core/llm/adapter
 */

import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { parseSse } from './sse.ts'
import { serializeRequest } from './serialize.ts'
import { translate } from './translate.ts'
import type { WireError } from './wire.ts'

/** One provider route owned by the adapter. */
export interface OpenAiAdapterRoute {
  /** Provider id used in `GenerateOptions.provider`. */
  provider: string
  /**
   * Base URL of the OpenAI-compatible API, e.g. `http://127.0.0.1:11434/v1`.
   * The adapter appends `/chat/completions` (and `/models`).
   */
  baseURL: string
  /** Bearer token; omitted for local servers that need none. */
  apiKey?: string
  /** Human-readable display name for selectors. */
  displayName?: string
  /**
   * Declared context capacity for the route's models, when known (tokens).
   * Surfaced through {@link resolveModel} so the harness budgets requests
   * against the real limit instead of a guessed default — LiteLLM's
   * `/v1/models` does not advertise context length (milestone-dogfood WI2).
   */
  contextWindow?: number
}

function normalizeBaseURL(baseURL: string): string {
  return baseURL.replace(/\/+$/, '')
}

/**
 * Stream one model request against an OpenAI-compatible endpoint.
 * @param routes - provider routes owned by this adapter.
 */
export class OpenAiCompatibleAdapter extends LlmAdapter {
  private readonly routes: ReadonlyMap<string, OpenAiAdapterRoute>

  constructor(routes: readonly OpenAiAdapterRoute[]) {
    super()
    const map = new Map<string, OpenAiAdapterRoute>()
    for (const route of routes) {
      if (map.has(route.provider)) throw new Error(`duplicate OpenAI adapter provider "${route.provider}"`)
      map.set(route.provider, { ...route, baseURL: normalizeBaseURL(route.baseURL) })
    }
    this.routes = map
  }

  /** All provider routes owned by this adapter. */
  providerRoutes(): readonly OpenAiAdapterRoute[] {
    return [...this.routes.values()].map(route => ({ ...route, baseURL: normalizeBaseURL(route.baseURL) }))
  }

  override providerInfo(provider: string): { id: string; name: string } {
    const route = this.routes.get(provider)
    return { id: provider, name: route?.displayName ?? provider }
  }

  /**
   * Resolve one exact model's metadata: identity plus the route's declared
   * context capacity. The harness validates and normalizes the context
   * (non-positive integers are rejected), so this only forwards what the
   * route declares — absent means "unknown", which keeps the base-class
   * behavior for routes without a declaration.
   */
  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const route = this.routes.get(provider)
    if (route === undefined) throw new Error(`unknown provider "${provider}"`)
    return {
      provider,
      id: model,
      name: model,
      ...(route.contextWindow !== undefined ? { context: { contextWindow: route.contextWindow } } : {}),
    }
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const route = this.routes.get(provider)
    if (route === undefined) throw new Error(`unknown provider "${provider}"`)
    try {
      const res = await fetch(`${route.baseURL}/models`, {
        headers: this.headers(route),
      })
      if (!res.ok) return []
      const body = (await res.json()) as { data?: Array<{ id: string; name?: string }> }
      return (body.data ?? [])
        .filter(entry => typeof entry.id === 'string')
        .map(entry => ({ provider, id: entry.id, name: entry.name ?? entry.id }))
    } catch {
      // Advisory catalog only: an unreachable endpoint lists nothing.
      return []
    }
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const route = this.routes.get(options.provider)
    if (route === undefined) {
      throw new LlmError(`no OpenAI adapter route for provider "${options.provider}"`, 'NO_ADAPTER')
    }
    const request = serializeRequest(options)
    let res: Response
    try {
      res = await fetch(`${route.baseURL}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...this.headers(route) },
        body: JSON.stringify(request),
        signal: options.signal,
      })
    } catch (error) {
      if (options.signal?.aborted === true) throw error
      throw new LlmError(
        `OpenAI endpoint ${route.baseURL} unreachable: ${(error as Error).message}`,
        'CONNECT',
        { cause: error },
      )
    }
    if (!res.ok || res.body === null) {
      const detail = await this.readErrorDetail(res)
      throw new LlmError(`OpenAI endpoint ${route.baseURL} returned HTTP ${res.status}: ${detail}`, 'SERVER', {
        status: res.status,
      })
    }
    yield* translate(parseSse(res.body))
  }

  private headers(route: OpenAiAdapterRoute): Record<string, string> {
    return route.apiKey !== undefined && route.apiKey.length > 0
      ? { authorization: `Bearer ${route.apiKey}` }
      : {}
  }

  private async readErrorDetail(res: Response): Promise<string> {
    try {
      const text = await res.text()
      const parsed = JSON.parse(text) as WireError
      if (parsed.error?.message !== undefined) return parsed.error.message
      return text.slice(0, 500)
    } catch {
      return 'no error body'
    }
  }
}
