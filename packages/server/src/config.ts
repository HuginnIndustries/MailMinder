/**
 * Runtime configuration for the MailMinder server, resolved from environment
 * variables at boot. Per-user settings (IMAP credentials, LLM route) live in
 * the SQLite settings table and are managed through the API; env vars only
 * pin the process itself.
 *
 * @module @mailminder/server/config
 */

import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** Default loopback port for the managed llama.cpp server (llama-server). */
export const DEFAULT_LLAMACPP_PORT = 8837

/**
 * Defaults for the local LLM route: the built-in llama.cpp helper's
 * OpenAI-compatible endpoint. llama-server serves whatever model it was
 * started with regardless of the requested model name, so the default model
 * id is a placeholder until the user picks a real route in settings.
 * Ollama, OpenAI, or any other OpenAI-compatible endpoint are equal
 * alternatives — selected in settings, none privileged in code.
 */
export const DEFAULT_LLM = {
  provider: 'llamacpp',
  baseURL: `http://127.0.0.1:${DEFAULT_LLAMACPP_PORT}/v1`,
  model: 'local',
  apiKey: '',
} as const

/** Process-level configuration for one server instance. */
export interface ServerConfig {
  /** Bind host. Defaults to loopback: MailMinder is a self-hosted local app. */
  host: string
  /** Bind port. */
  port: number
  /** Root for all local state (SQLite db, session logs, DSH homes). */
  dataDir: string
  /** When set, every /api request must present this bearer token. */
  token: string
  /** Fallback LLM route used until settings override it. */
  llm: { provider: string; baseURL: string; model: string; apiKey: string; contextWindow?: number }
  /** Maximum messages fetched per folder on the first IMAP sync of a folder. */
  imapInitialSyncLimit: number
  /** Loopback port for the managed llama.cpp server. */
  llamaCppPort: number
  /** Explicit llama-server binary path; PATH lookup when unset. */
  llamaServerBinary?: string
  /** Extra llama-server argv (MAILMINDER_LLAMA_ARGS, whitespace-split). */
  llamaExtraArgs: string[]
}

/** One named LLM route (OpenAI-compatible endpoint). */
export interface LlmRoute {
  provider: string
  baseURL: string
  apiKey: string
  model: string
  displayName: string
  /**
   * Declared context capacity for the route's models, when known (tokens).
   * Feeds the harness's request-context budgeting — LiteLLM's `/v1/models`
   * does not advertise context length, so a local proxy route must declare
   * it or sessions budget against a guessed default (milestone-dogfood WI2).
   */
  contextWindow?: number
}

/**
 * Parse one optional positive-integer context-window value. Returns the
 * parsed number, `undefined` for unset/blank, or `undefined` with a warning
 * for garbage — a bad declaration must not silently reintroduce the guessed
 * default the setting exists to fix.
 */
export function parseContextWindow(raw: string | undefined, label: string): number | undefined {
  const text = raw?.trim() ?? ''
  if (text === '') return undefined
  const parsed = Number.parseInt(text, 10)
  if (!Number.isInteger(parsed) || parsed <= 0 || String(parsed) !== text) {
    console.warn(`[mailminder] ${label} "${raw}" is not a positive integer — ignoring`)
    return undefined
  }
  return parsed
}

/**
 * Build the LLM route list from env-fallback config + stored settings.
 * Settings win per key; a blank settings value falls through to the env or
 * built-in default. Exported for tests and used by the server boot.
 */
export function llmRoutesFromSettings(config: ServerConfig, settings: Record<string, string>): LlmRoute[] {
  const provider = settings.llm_provider || config.llm.provider
  const baseURL = settings.llm_base_url || config.llm.baseURL
  const model = settings.llm_model || config.llm.model
  const apiKey = settings.llm_api_key || config.llm.apiKey
  const contextWindow = parseContextWindow(settings.llm_context_window, 'llm_context_window setting')
    ?? config.llm.contextWindow
  return [{
    provider,
    baseURL,
    model,
    apiKey,
    displayName: `${provider} / ${model}`,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
  }]
}

/**
 * Resolve server configuration from the environment and prepare the data
 * directory. Never throws on missing env vars — every value has a safe
 * self-hosted default; the token is the only deliberate opt-in.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const dataDir = resolve(env.MAILMINDER_DATA_DIR ?? join(process.cwd(), 'data'))
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(join(dataDir, 'sessions'), { recursive: true })
  const llamaCppPort = Number.parseInt(env.MAILMINDER_LLAMACPP_PORT ?? String(DEFAULT_LLAMACPP_PORT), 10)
  return {
    host: env.MAILMINDER_HOST ?? '127.0.0.1',
    port: Number.parseInt(env.MAILMINDER_PORT ?? '8787', 10),
    dataDir,
    token: env.MAILMINDER_TOKEN ?? '',
    llm: {
      provider: env.MAILMINDER_LLM_PROVIDER ?? DEFAULT_LLM.provider,
      // The default base URL follows the managed llama.cpp port so an env
      // port override keeps the built-in route pointing at its own server.
      baseURL: env.MAILMINDER_LLM_BASE_URL ?? `http://127.0.0.1:${llamaCppPort}/v1`,
      model: env.MAILMINDER_LLM_MODEL ?? DEFAULT_LLM.model,
      apiKey: env.MAILMINDER_LLM_API_KEY ?? DEFAULT_LLM.apiKey,
      contextWindow: parseContextWindow(env.MAILMINDER_LLM_CONTEXT_WINDOW, 'MAILMINDER_LLM_CONTEXT_WINDOW'),
    },
    llamaCppPort,
    ...(env.MAILMINDER_LLAMA_SERVER !== undefined && env.MAILMINDER_LLAMA_SERVER !== ''
      ? { llamaServerBinary: env.MAILMINDER_LLAMA_SERVER }
      : {}),
    // Escape hatch for machine-specific llama-server flags (e.g. "-ngl 0" to
    // force CPU inference). Appended after the built-in defaults.
    llamaExtraArgs: (env.MAILMINDER_LLAMA_ARGS ?? '').split(/\s+/).filter(a => a !== ''),
    // The documented name wins; MAILMINDER_IMAP_LIMIT is kept as a deprecated
    // alias for anyone who pinned it.
    imapInitialSyncLimit: Number.parseInt(env.MAILMINDER_IMAP_INITIAL_SYNC_LIMIT ?? env.MAILMINDER_IMAP_LIMIT ?? '500', 10),
  }
}

/** Data-directory layout used across the server. */
export function dataPaths(dataDir: string): {
  dbFile: string
  sessionLogDir: string
  dshHome: string
  dshAgentsHome: string
} {
  const dshHome = join(dataDir, 'dsh-home')
  const dshAgentsHome = join(dataDir, 'dsh-agents')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(dshAgentsHome, { recursive: true })
  return {
    dbFile: join(dataDir, 'mailminder.db'),
    sessionLogDir: join(dataDir, 'sessions'),
    dshHome,
    dshAgentsHome,
  }
}
