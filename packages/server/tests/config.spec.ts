/**
 * Tests for the env→config surface and the settings→route builder: the
 * optional context-window declaration (env + settings) that threads into the
 * LLM adapter (milestone-dogfood WI2).
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { llmRoutesFromSettings, loadConfig, parseContextWindow, type ServerConfig } from '../src/config.ts'

let dir: string | undefined

function bootConfig(env: Record<string, string | undefined> = {}): ServerConfig {
  dir = mkdtempSync(join(tmpdir(), 'mailminder-config-'))
  return loadConfig({ MAILMINDER_DATA_DIR: dir, ...env })
}

afterEach(() => {
  vi.restoreAllMocks()
  if (dir !== undefined) {
    rmSync(dir, { recursive: true, force: true })
    dir = undefined
  }
})

describe('parseContextWindow', () => {
  it('parses a positive integer and trims whitespace', () => {
    expect(parseContextWindow('131072', 'test')).toBe(131072)
    expect(parseContextWindow('  131072  ', 'test')).toBe(131072)
  })

  it('returns undefined for unset and blank', () => {
    expect(parseContextWindow(undefined, 'test')).toBeUndefined()
    expect(parseContextWindow('', 'test')).toBeUndefined()
    expect(parseContextWindow('   ', 'test')).toBeUndefined()
  })

  it('rejects garbage, zero, negatives, and floats with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const bad of ['abc', '0', '-1', '131072.5', '0131072', '1e5']) {
      expect(parseContextWindow(bad, 'test'), bad).toBeUndefined()
    }
    expect(warn).toHaveBeenCalledTimes(6)
  })
})

describe('loadConfig llm.contextWindow', () => {
  it('defaults to undefined when MAILMINDER_LLM_CONTEXT_WINDOW is unset', () => {
    expect(bootConfig().llm.contextWindow).toBeUndefined()
  })

  it('parses a valid MAILMINDER_LLM_CONTEXT_WINDOW', () => {
    expect(bootConfig({ MAILMINDER_LLM_CONTEXT_WINDOW: '131072' }).llm.contextWindow).toBe(131072)
  })

  it('ignores an invalid MAILMINDER_LLM_CONTEXT_WINDOW with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(bootConfig({ MAILMINDER_LLM_CONTEXT_WINDOW: 'garbage' }).llm.contextWindow).toBeUndefined()
    expect(warn).toHaveBeenCalledOnce()
  })
})

describe('llmRoutesFromSettings', () => {
  it('builds one route from config defaults when settings are empty', () => {
    const routes = llmRoutesFromSettings(bootConfig(), {})
    expect(routes).toHaveLength(1)
    // The built-in llama.cpp helper is the default route; Ollama and cloud
    // providers are equal alternatives selected in settings.
    expect(routes[0]).toMatchObject({
      provider: 'llamacpp',
      baseURL: 'http://127.0.0.1:8837/v1',
      model: 'local',
      displayName: 'llamacpp / local',
    })
    expect(routes[0].contextWindow).toBeUndefined()
  })

  it('the default base URL follows a llama.cpp port override', () => {
    const config = bootConfig({ MAILMINDER_LLAMACPP_PORT: '9123' })
    expect(config.llamaCppPort).toBe(9123)
    expect(llmRoutesFromSettings(config, {})[0].baseURL).toBe('http://127.0.0.1:9123/v1')
  })

  it('settings win per key; a declared context window rides the route', () => {
    const config = bootConfig({ MAILMINDER_LLM_CONTEXT_WINDOW: '8192' })
    const routes = llmRoutesFromSettings(config, {
      llm_provider: 'litellm',
      llm_base_url: 'http://127.0.0.1:4000/v1',
      llm_model: 'coding',
      llm_context_window: '131072',
    })
    expect(routes[0]).toMatchObject({
      provider: 'litellm',
      baseURL: 'http://127.0.0.1:4000/v1',
      model: 'coding',
      displayName: 'litellm / coding',
      contextWindow: 131072,
    })
  })

  it('a blank or invalid settings value falls back to the env declaration', () => {
    const config = bootConfig({ MAILMINDER_LLM_CONTEXT_WINDOW: '131072' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(llmRoutesFromSettings(config, { llm_context_window: '' })[0].contextWindow).toBe(131072)
    expect(llmRoutesFromSettings(config, { llm_context_window: 'junk' })[0].contextWindow).toBe(131072)
    expect(warn).toHaveBeenCalledOnce()
  })

  it('no declaration anywhere → route carries no contextWindow (harness default)', () => {
    const routes = llmRoutesFromSettings(bootConfig(), { llm_context_window: '' })
    expect(routes[0]).not.toHaveProperty('contextWindow')
  })
})
