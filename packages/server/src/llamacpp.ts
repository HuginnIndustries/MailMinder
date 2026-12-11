/**
 * The built-in local model helper: manages a llama.cpp `llama-server`
 * process and a local GGUF model library, with model downloads streamed
 * from Hugging Face into the data directory.
 *
 * Boundaries, mirroring the rest of the server:
 * - Filesystem writes stay inside the configured models directory; repo ids
 *   and file paths from clients are validated before any path or URL is
 *   built from them.
 * - The managed server binds loopback only.
 * - Network I/O goes through an injectable fetch so the pure parts (parsers,
 *   arg building, validation) and the download loop are testable offline.
 *
 * @module @mailminder/server/llamacpp
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

// ── contracts ─────────────────────────────────────────────────────────────

/** One GGUF file in the local model library. */
export interface LocalModel {
  file: string
  sizeBytes: number
  modifiedAt: number
}

/** One Hugging Face model repo from a GGUF search. */
export interface HfModelHit {
  repo: string
  downloads: number
  likes: number
  updatedAt: string
}

/** One downloadable GGUF file inside a Hugging Face repo. */
export interface HfGgufFile {
  path: string
  sizeBytes: number
}

/** One in-flight (or settled) model download. */
export interface DownloadState {
  id: string
  repo: string
  file: string
  totalBytes: number
  receivedBytes: number
  status: 'downloading' | 'done' | 'error' | 'cancelled'
  error: string | null
}

/** The managed llama-server process state. */
export interface ServerState {
  state: 'stopped' | 'starting' | 'running' | 'error'
  model: string | null
  port: number
  error: string | null
}

/** Everything the settings UI needs in one status payload. */
export interface LlamaCppStatus {
  binary: { found: boolean; path: string | null }
  server: ServerState
  models: LocalModel[]
  downloads: DownloadState[]
}

export interface LlamaCppManagerOptions {
  /** Directory that holds downloaded .gguf files. Created when missing. */
  modelsDir: string
  /** Loopback port for the managed llama-server. */
  port: number
  /** Explicit llama-server binary path (env override); PATH lookup otherwise. */
  binaryPath?: string
  /** Extra llama-server argv appended after the defaults (MAILMINDER_LLAMA_ARGS). */
  extraArgs?: readonly string[]
  /** Injectable fetch for tests. */
  fetchImpl?: typeof fetch
}

// ── validation (pure, exported for tests) ─────────────────────────────────

const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/
const PATH_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9_. -]{0,254}$/

/** True for a well-formed `owner/name` Hugging Face repo id. */
export function isValidRepoId(repo: string): boolean {
  return REPO_RE.test(repo)
}

/**
 * True for a safe repo-relative GGUF path: plain segments (no `..`, no
 * absolute paths, no hidden files) ending in `.gguf`.
 */
export function isValidGgufPath(path: string): boolean {
  if (!path.toLowerCase().endsWith('.gguf')) return false
  const segments = path.split('/')
  return segments.length >= 1 && segments.length <= 6 && segments.every(s => PATH_SEGMENT_RE.test(s))
}

/** True for a bare .gguf filename already in the local library. */
export function isValidLocalModelName(file: string): boolean {
  return !file.includes('/') && isValidGgufPath(file)
}

// ── HF response parsing (pure, exported for tests) ────────────────────────

/** Parse the HF `/api/models` search response into repo hits. */
export function parseHfModels(body: unknown): HfModelHit[] {
  if (!Array.isArray(body)) return []
  const hits: HfModelHit[] = []
  for (const entry of body) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    const repo = typeof record.id === 'string' ? record.id : ''
    if (!isValidRepoId(repo)) continue
    hits.push({
      repo,
      downloads: typeof record.downloads === 'number' ? record.downloads : 0,
      likes: typeof record.likes === 'number' ? record.likes : 0,
      updatedAt: typeof record.lastModified === 'string' ? record.lastModified : '',
    })
  }
  return hits
}

/** Parse the HF `/api/models/{repo}/tree/main` response into GGUF files. */
export function parseHfTree(body: unknown): HfGgufFile[] {
  if (!Array.isArray(body)) return []
  const files: HfGgufFile[] = []
  for (const entry of body) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    if (record.type !== 'file') continue
    const path = typeof record.path === 'string' ? record.path : ''
    if (!isValidGgufPath(path)) continue
    files.push({ path, sizeBytes: typeof record.size === 'number' ? record.size : 0 })
  }
  return files.sort((a, b) => a.sizeBytes - b.sizeBytes)
}

/** Build the llama-server argv (without the binary itself). */
export function buildServerArgs(
  modelPath: string,
  port: number,
  contextWindow?: number,
  extraArgs: readonly string[] = [],
): string[] {
  // --jinja enables the model's chat template, which llama-server requires
  // before it will accept the OpenAI `tools` param — without it every agent
  // turn fails with "tools param requires --jinja flag" (verified live).
  const args = ['-m', modelPath, '--host', '127.0.0.1', '--port', String(port), '--jinja']
  if (contextWindow !== undefined && Number.isInteger(contextWindow) && contextWindow > 0) {
    args.push('--ctx-size', String(contextWindow))
  }
  // User-supplied flags (MAILMINDER_LLAMA_ARGS) go last so they can override
  // the defaults — e.g. `-ngl 0` to force CPU, or `--flash-attn`.
  args.push(...extraArgs)
  return args
}

// ── the manager ───────────────────────────────────────────────────────────

const HF_BASE = 'https://huggingface.co'
const HEALTH_TIMEOUT_MS = 2_000
// First completion may compile kernels / warm caches; give it real time.
const SELF_TEST_TIMEOUT_MS = 60_000

/** Outcome of the post-start generation self-test. */
export type SelfTestResult = { kind: 'ok' } | { kind: 'defer' } | { kind: 'failed'; message: string }

/**
 * One tiny tools-bearing completion against a freshly healthy server. This
 * is the contract the agent actually needs — /health alone proved
 * insufficient in the field: a broken llama.cpp build (Fedora b6153)
 * reported healthy, then segfaulted on the first real completion.
 *
 * 'ok' promotes the server to running; 'failed' (a definitive HTTP error)
 * surfaces as an error state; 'defer' (connection died or timed out) leaves
 * the state alone — the process exit handler owns a crash diagnostic
 * (signal + stderr tail), and a live-but-slow server gets retried on the
 * next status poll.
 */
export async function runGenerationSelfTest(fetchImpl: typeof fetch, port: number): Promise<SelfTestResult> {
  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'self-test',
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 4,
        stream: false,
        tools: [{
          type: 'function',
          function: {
            name: 'noop',
            description: 'no-op probe',
            parameters: { type: 'object', properties: {} },
          },
        }],
      }),
      signal: AbortSignal.timeout(SELF_TEST_TIMEOUT_MS),
    })
    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      return { kind: 'failed', message: `generation self-test failed: HTTP ${res.status} ${detail.slice(0, 300)}` }
    }
    return { kind: 'ok' }
  } catch {
    return { kind: 'defer' }
  }
}

export class LlamaCppManager {
  private readonly modelsDir: string
  readonly port: number
  private readonly binaryOverride: string | undefined
  private readonly extraArgs: readonly string[]
  private readonly fetchImpl: typeof fetch

  private binary: { found: boolean; path: string | null } | null = null
  private child: ChildProcess | null = null
  private server: ServerState
  private selfTested = false
  private downloads = new Map<string, DownloadState>()
  private aborts = new Map<string, AbortController>()
  private downloadSeq = 0

  constructor(options: LlamaCppManagerOptions) {
    this.modelsDir = options.modelsDir
    this.port = options.port
    this.binaryOverride = options.binaryPath
    this.extraArgs = options.extraArgs ?? []
    this.fetchImpl = options.fetchImpl ?? fetch
    this.server = { state: 'stopped', model: null, port: options.port, error: null }
    mkdirSync(this.modelsDir, { recursive: true })
  }

  // ── binary discovery ────────────────────────────────────────────────

  /**
   * Locate the llama-server binary. Cached once found; rechecked while
   * missing so an install during the session is picked up without a restart.
   */
  detectBinary(): { found: boolean; path: string | null } {
    if (this.binary !== null && this.binary.found) return this.binary
    const candidate = this.binaryOverride ?? 'llama-server'
    const probe = spawnSync(candidate, ['--version'], { timeout: 5_000, encoding: 'utf8' })
    // llama-server prints its version and exits 0; ENOENT means not installed.
    this.binary = probe.error === undefined
      ? { found: true, path: candidate }
      : { found: false, path: null }
    return this.binary
  }

  // ── local model library ─────────────────────────────────────────────

  listModels(): LocalModel[] {
    const models: LocalModel[] = []
    for (const file of readdirSync(this.modelsDir)) {
      if (!file.toLowerCase().endsWith('.gguf')) continue
      const info = statSync(join(this.modelsDir, file))
      if (!info.isFile()) continue
      models.push({ file, sizeBytes: info.size, modifiedAt: Math.floor(info.mtimeMs / 1000) })
    }
    return models.sort((a, b) => a.file.localeCompare(b.file))
  }

  /** Delete one library file. The running server keeps its open handle. */
  deleteModel(file: string): boolean {
    if (!isValidLocalModelName(file)) return false
    const path = join(this.modelsDir, file)
    if (!existsSync(path)) return false
    rmSync(path)
    return true
  }

  // ── Hugging Face catalog ────────────────────────────────────────────

  async searchHf(query: string): Promise<HfModelHit[]> {
    const params = new URLSearchParams({
      search: query,
      filter: 'gguf',
      sort: 'downloads',
      direction: '-1',
      limit: '20',
    })
    const res = await this.fetchImpl(`${HF_BASE}/api/models?${params.toString()}`)
    if (!res.ok) throw new Error(`Hugging Face search failed: HTTP ${res.status}`)
    return parseHfModels(await res.json())
  }

  async listHfFiles(repo: string): Promise<HfGgufFile[]> {
    if (!isValidRepoId(repo)) throw new Error('invalid repo id')
    const [owner, name] = repo.split('/')
    const url = `${HF_BASE}/api/models/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/tree/main?recursive=true`
    const res = await this.fetchImpl(url)
    if (!res.ok) throw new Error(`Hugging Face repo listing failed: HTTP ${res.status}`)
    return parseHfTree(await res.json())
  }

  // ── downloads ───────────────────────────────────────────────────────

  /**
   * Start one background download of a GGUF file from a Hugging Face repo
   * into the models directory. Returns the download id for progress polling.
   * The write goes to a `.part` file and is renamed only on completion, so
   * a crashed or cancelled download never masquerades as a usable model.
   */
  startDownload(repo: string, file: string): DownloadState {
    if (!isValidRepoId(repo)) throw new Error('invalid repo id')
    if (!isValidGgufPath(file)) throw new Error('invalid model file path')
    const target = basename(file)
    for (const d of this.downloads.values()) {
      if (d.status === 'downloading' && basename(d.file) === target) {
        throw new Error(`"${target}" is already downloading`)
      }
    }
    this.downloadSeq += 1
    const id = `dl_${this.downloadSeq}`
    const state: DownloadState = {
      id, repo, file, totalBytes: 0, receivedBytes: 0, status: 'downloading', error: null,
    }
    this.downloads.set(id, state)
    const abort = new AbortController()
    this.aborts.set(id, abort)
    void this.runDownload(state, abort.signal).finally(() => this.aborts.delete(id))
    return state
  }

  private async runDownload(state: DownloadState, signal: AbortSignal): Promise<void> {
    const partPath = join(this.modelsDir, `${basename(state.file)}.part`)
    try {
      const segments = state.file.split('/').map(encodeURIComponent).join('/')
      const [owner, name] = state.repo.split('/')
      const url = `${HF_BASE}/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/resolve/main/${segments}`
      const res = await this.fetchImpl(url, { signal })
      if (!res.ok || res.body === null) {
        throw new Error(`download failed: HTTP ${res.status}`)
      }
      state.totalBytes = Number.parseInt(res.headers.get('content-length') ?? '0', 10) || 0
      const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          state.receivedBytes += chunk.length
          cb(null, chunk)
        },
      })
      await pipeline(
        Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>),
        counter,
        createWriteStream(partPath),
        { signal },
      )
      renameSync(partPath, join(this.modelsDir, basename(state.file)))
      state.status = 'done'
    } catch (error) {
      rmSync(partPath, { force: true })
      if (signal.aborted) {
        state.status = 'cancelled'
      } else {
        state.status = 'error'
        state.error = error instanceof Error ? error.message : String(error)
      }
    }
  }

  cancelDownload(id: string): boolean {
    const abort = this.aborts.get(id)
    if (abort === undefined) return false
    abort.abort()
    return true
  }

  /** Drop settled download rows so the status list stays short. */
  clearSettledDownloads(): void {
    for (const [id, d] of this.downloads) {
      if (d.status !== 'downloading') this.downloads.delete(id)
    }
  }

  // ── managed server ──────────────────────────────────────────────────

  /**
   * Spawn llama-server on the loopback port with one library model. The call
   * returns once the process is up ('starting'); status() flips it to
   * 'running' when /health reports ready (model load can take a while).
   */
  startServer(file: string, contextWindow?: number): ServerState {
    if (!isValidLocalModelName(file)) throw new Error('invalid model file')
    const modelPath = join(this.modelsDir, file)
    if (!existsSync(modelPath)) throw new Error(`model not found: ${file}`)
    const binary = this.detectBinary()
    if (!binary.found || binary.path === null) {
      throw new Error('llama-server binary not found — install llama.cpp or set MAILMINDER_LLAMA_SERVER')
    }
    if (this.child !== null) this.stopServer()

    const child = spawn(binary.path, buildServerArgs(modelPath, this.port, contextWindow, this.extraArgs), {
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let stderrTail = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2000)
    })
    child.on('exit', (code, signal) => {
      if (this.child === child) {
        this.child = null
        // A clean stop lands in stopServer(); reaching here means it died.
        // `code` is null on a signal death (e.g. SIGSEGV from a broken
        // build), so name the signal — it is the diagnostic that matters.
        const cause = code !== null ? `code ${String(code)}` : `signal ${signal ?? 'unknown'}`
        this.server = {
          state: 'error',
          model: file,
          port: this.port,
          error: `llama-server died (${cause}): ${stderrTail.split('\n').slice(-3).join(' ').trim()}`,
        }
      }
    })
    child.on('error', (error) => {
      if (this.child === child) {
        this.child = null
        this.server = { state: 'error', model: file, port: this.port, error: error.message }
      }
    })
    this.child = child
    this.selfTested = false
    this.server = { state: 'starting', model: file, port: this.port, error: null }
    return this.server
  }

  stopServer(): ServerState {
    const child = this.child
    this.child = null
    if (child !== null) child.kill('SIGTERM')
    this.selfTested = false
    this.server = { state: 'stopped', model: null, port: this.port, error: null }
    return this.server
  }

  private async probeHealth(): Promise<boolean> {
    try {
      const res = await this.fetchImpl(`http://127.0.0.1:${this.port}/health`, {
        signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
      })
      return res.ok
    } catch {
      return false
    }
  }

  // ── status ──────────────────────────────────────────────────────────

  async status(): Promise<LlamaCppStatus> {
    if (this.child !== null && (this.server.state === 'starting' || this.server.state === 'running')) {
      const healthy = await this.probeHealth()
      // Loading a big model takes a while: stay 'starting' until the first
      // healthy probe; after that an unhealthy probe is just a busy server,
      // not a regression to 'starting'.
      if (healthy && this.server.state === 'starting' && !this.selfTested) {
        const result = await runGenerationSelfTest(this.fetchImpl, this.port)
        // The process may have died during the test; only advance when it
        // is still ours and no handler flipped the state meanwhile. A
        // 'defer' changes nothing: either the exit handler is about to
        // record the crash, or the next poll retries.
        if (this.child !== null && this.server.state === 'starting') {
          if (result.kind === 'failed') {
            this.stopServer()
            this.server = {
              state: 'error',
              model: null,
              port: this.port,
              error: `${result.message} — the model server starts but cannot serve agent requests. Your llama.cpp build may be too old; official releases are at github.com/ggml-org/llama.cpp.`,
            }
          } else if (result.kind === 'ok') {
            this.selfTested = true
            this.server = { ...this.server, state: 'running' }
          }
        }
      }
    }
    return {
      binary: this.detectBinary(),
      server: this.server,
      models: this.listModels(),
      downloads: [...this.downloads.values()],
    }
  }

  /** Kill the managed process on shutdown. */
  dispose(): void {
    for (const abort of this.aborts.values()) abort.abort()
    this.stopServer()
  }
}
