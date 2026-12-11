/**
 * Tests for the OpenAI-compatible adapter's model-metadata surface: the
 * route-declared context capacity surfaced through `resolveModel` (and the
 * base `prepareCall` path the harness actually calls), per milestone-dogfood
 * WI2's context-window wiring.
 */

import { describe, expect, it } from 'vitest'
import { OpenAiCompatibleAdapter, type OpenAiAdapterRoute } from '../src/llm/adapter.ts'

function adapter(routes: OpenAiAdapterRoute[]): OpenAiCompatibleAdapter {
  return new OpenAiCompatibleAdapter(routes)
}

describe('OpenAiCompatibleAdapter.resolveModel', () => {
  it('returns the route-declared context window', async () => {
    const a = adapter([{ provider: 'litellm', baseURL: 'http://127.0.0.1:4000/v1', contextWindow: 131072 }])
    const info = await a.resolveModel('litellm', 'coding')
    expect(info).toEqual({
      provider: 'litellm',
      id: 'coding',
      name: 'coding',
      context: { contextWindow: 131072 },
    })
  })

  it('omits context entirely when the route declares none (base-class behavior)', async () => {
    const a = adapter([{ provider: 'ollama', baseURL: 'http://127.0.0.1:11434/v1' }])
    const info = await a.resolveModel('ollama', 'llama3.1')
    expect(info).toEqual({ provider: 'ollama', id: 'llama3.1', name: 'llama3.1' })
    expect(info).not.toHaveProperty('context')
  })

  it('throws for a provider the adapter does not own', async () => {
    const a = adapter([{ provider: 'ollama', baseURL: 'http://127.0.0.1:11434/v1' }])
    await expect(a.resolveModel('nope', 'm')).rejects.toThrow('unknown provider "nope"')
  })

  it('prepareCall (base implementation) carries the declared context to the harness', async () => {
    const a = adapter([{ provider: 'litellm', baseURL: 'http://127.0.0.1:4000/v1', contextWindow: 131072 }])
    const prepared = await a.prepareCall('litellm', 'coding')
    expect(prepared.model.context).toEqual({ contextWindow: 131072 })
    // The stream entry point stays bound to this adapter instance.
    expect(typeof prepared.stream).toBe('function')
  })

  it('normalizes trailing slashes off route base URLs (existing constructor contract)', () => {
    const a = adapter([{ provider: 'litellm', baseURL: 'http://127.0.0.1:4000/v1///', contextWindow: 131072 }])
    expect(a.providerRoutes()[0]?.baseURL).toBe('http://127.0.0.1:4000/v1')
    expect(a.providerRoutes()[0]?.contextWindow).toBe(131072)
  })
})
