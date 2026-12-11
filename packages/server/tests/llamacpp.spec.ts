/**
 * Tests for the llama.cpp helper: input validation (repo ids and GGUF paths
 * are the only client strings that reach the filesystem or URLs), Hugging
 * Face response parsing, server argv building, and the download lifecycle
 * (part-file isolation, progress, cancellation) against a fake fetch.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  LlamaCppManager,
  buildServerArgs,
  runGenerationSelfTest,
  isValidGgufPath,
  isValidLocalModelName,
  isValidRepoId,
  parseHfModels,
  parseHfTree,
} from '../src/llamacpp.ts'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mailminder-llamacpp-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function makeManager(fetchImpl: typeof fetch): LlamaCppManager {
  return new LlamaCppManager({ modelsDir: join(dir, 'models'), port: 8837, fetchImpl })
}

async function waitFor(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise((r) => setTimeout(r, 10))
  }
}

describe('validation', () => {
  it('accepts well-formed repo ids and rejects traversal shapes', () => {
    expect(isValidRepoId('TheBloke/Llama-3-8B-GGUF')).toBe(true)
    expect(isValidRepoId('unsloth/Qwen2.5-7B-Instruct-GGUF')).toBe(true)
    for (const bad of ['', 'noslash', 'a/b/c', '../x/y', 'owner/..', '.hidden/repo', 'owner/name?x=1', 'owner /name']) {
      expect(isValidRepoId(bad), bad).toBe(false)
    }
  })

  it('accepts plain .gguf paths and rejects escapes, hidden files, and other extensions', () => {
    expect(isValidGgufPath('model-q4_k_m.gguf')).toBe(true)
    expect(isValidGgufPath('sub/model.Q4_K_M.GGUF')).toBe(true)
    for (const bad of ['model.bin', '../model.gguf', 'a/../b.gguf', '/abs/model.gguf', '.hidden.gguf', 'a//b.gguf', '']) {
      expect(isValidGgufPath(bad), bad).toBe(false)
    }
  })

  it('local model names must be bare .gguf filenames', () => {
    expect(isValidLocalModelName('model.gguf')).toBe(true)
    expect(isValidLocalModelName('sub/model.gguf')).toBe(false)
    expect(isValidLocalModelName('..gguf')).toBe(false)
  })
})

describe('Hugging Face parsing', () => {
  it('parses search hits and drops malformed entries', () => {
    const hits = parseHfModels([
      { id: 'unsloth/Qwen-GGUF', downloads: 1200, likes: 7, lastModified: '2026-01-01T00:00:00Z' },
      { id: '../evil/repo', downloads: 1 },
      { downloads: 5 },
      'garbage',
    ])
    expect(hits).toEqual([
      { repo: 'unsloth/Qwen-GGUF', downloads: 1200, likes: 7, updatedAt: '2026-01-01T00:00:00Z' },
    ])
  })

  it('parses tree listings to GGUF files only, sorted by size', () => {
    const files = parseHfTree([
      { type: 'file', path: 'big.Q8_0.gguf', size: 9_000 },
      { type: 'file', path: 'small.Q4_K_M.gguf', size: 4_000 },
      { type: 'file', path: 'README.md', size: 10 },
      { type: 'directory', path: 'sub' },
      { type: 'file', path: '../escape.gguf', size: 1 },
    ])
    expect(files).toEqual([
      { path: 'small.Q4_K_M.gguf', sizeBytes: 4_000 },
      { path: 'big.Q8_0.gguf', sizeBytes: 9_000 },
    ])
  })

  it('tolerates non-array bodies', () => {
    expect(parseHfModels({ error: 'nope' })).toEqual([])
    expect(parseHfTree(null)).toEqual([])
  })
})

describe('buildServerArgs', () => {
  it('binds loopback, enables --jinja for tool calls, and forwards the context window only when valid', () => {
    // --jinja is required for the OpenAI tools param (pinned by a live repro:
    // llama-server returns HTTP 500 "tools param requires --jinja flag").
    expect(buildServerArgs('/x/m.gguf', 8837)).toEqual(['-m', '/x/m.gguf', '--host', '127.0.0.1', '--port', '8837', '--jinja'])
    expect(buildServerArgs('/x/m.gguf', 8837, 8192)).toContain('--ctx-size')
    expect(buildServerArgs('/x/m.gguf', 8837, -1)).not.toContain('--ctx-size')
  })

  it('appends user extra args after the defaults so they can override', () => {
    const args = buildServerArgs('/x/m.gguf', 8837, undefined, ['-ngl', '0'])
    expect(args.slice(-2)).toEqual(['-ngl', '0'])
    expect(args).toContain('--jinja')
  })
})

describe('downloads', () => {
  it('streams a file into the library via a .part file and reports progress', async () => {
    const payload = new Uint8Array(64 * 1024).fill(7)
    const manager = makeManager(async () =>
      new Response(new Blob([payload]).stream(), {
        status: 200,
        headers: { 'content-length': String(payload.length) },
      }),
    )
    const state = manager.startDownload('owner/repo', 'sub/model.Q4_K_M.gguf')
    expect(state.status).toBe('downloading')
    await waitFor(() => state.status === 'done')
    expect(state.receivedBytes).toBe(payload.length)
    expect(state.totalBytes).toBe(payload.length)
    const saved = join(dir, 'models', 'model.Q4_K_M.gguf')
    expect(existsSync(saved)).toBe(true)
    expect(existsSync(`${saved}.part`)).toBe(false)
    expect(readFileSync(saved).length).toBe(payload.length)
    expect(manager.listModels()).toMatchObject([{ file: 'model.Q4_K_M.gguf', sizeBytes: payload.length }])
  })

  it('a failed download leaves no library file behind', async () => {
    const manager = makeManager(async () => new Response('denied', { status: 403 }))
    const state = manager.startDownload('owner/repo', 'model.gguf')
    await waitFor(() => state.status === 'error')
    expect(state.error).toContain('403')
    expect(manager.listModels()).toEqual([])
    expect(existsSync(join(dir, 'models', 'model.gguf.part'))).toBe(false)
  })

  it('cancellation settles the download as cancelled and cleans the part file', async () => {
    // An endless stream: the download can only end via cancel.
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(1024))
        return new Promise((r) => setTimeout(r, 5))
      },
    })
    const manager = makeManager(async (_url, init) => {
      // Respect the abort signal like real fetch: the body errors on abort.
      init?.signal?.addEventListener('abort', () => {
        void endless.cancel().catch(() => {})
      })
      return new Response(endless, { status: 200 })
    })
    const state = manager.startDownload('owner/repo', 'model.gguf')
    await waitFor(() => state.receivedBytes > 0)
    expect(manager.cancelDownload(state.id)).toBe(true)
    await waitFor(() => state.status !== 'downloading')
    expect(state.status).toBe('cancelled')
    expect(existsSync(join(dir, 'models', 'model.gguf.part'))).toBe(false)
    expect(manager.listModels()).toEqual([])
  })

  it('rejects invalid repo ids and file paths before any I/O', () => {
    const manager = makeManager(async () => new Response('[]'))
    expect(() => manager.startDownload('../evil', 'model.gguf')).toThrow('invalid repo id')
    expect(() => manager.startDownload('owner/repo', '../../etc/passwd')).toThrow('invalid model file path')
  })

  it('refuses a duplicate in-flight download of the same target file', async () => {
    const endless = () =>
      new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new Uint8Array(16))
          return new Promise((r) => setTimeout(r, 5))
        },
      })
    const manager = makeManager(async () => new Response(endless(), { status: 200 }))
    const first = manager.startDownload('owner/repo', 'model.gguf')
    expect(() => manager.startDownload('other/repo', 'sub/model.gguf')).toThrow('already downloading')
    manager.cancelDownload(first.id)
    await waitFor(() => first.status === 'cancelled')
  })
})

describe('library and status', () => {
  it('lists only .gguf files and deletes by validated name', async () => {
    const modelsDir = join(dir, 'models')
    const manager = makeManager(async () => new Response('[]'))
    writeFileSync(join(modelsDir, 'a.gguf'), 'x')
    writeFileSync(join(modelsDir, 'notes.txt'), 'x')
    writeFileSync(join(modelsDir, 'b.gguf.part'), 'x')
    expect(manager.listModels().map((m) => m.file)).toEqual(['a.gguf'])
    expect(manager.deleteModel('../a.gguf')).toBe(false)
    expect(manager.deleteModel('missing.gguf')).toBe(false)
    expect(manager.deleteModel('a.gguf')).toBe(true)
    expect(manager.listModels()).toEqual([])
  })

  it('status reports a stopped server, the library, and settled downloads', async () => {
    const manager = makeManager(async () => new Response('ok', { status: 200 }))
    const status = await manager.status()
    expect(status.server).toEqual({ state: 'stopped', model: null, port: 8837, error: null })
    expect(status.models).toEqual([])
    expect(status.downloads).toEqual([])
    expect(typeof status.binary.found).toBe('boolean')
  })

  it('startServer refuses unknown models and missing binaries cleanly', () => {
    const manager = makeManager(async () => new Response('[]'))
    expect(() => manager.startServer('missing.gguf')).toThrow('model not found')
    expect(() => manager.startServer('../x.gguf')).toThrow('invalid model file')
  })
})

describe('runGenerationSelfTest', () => {
  it('passes on a 200, sends a tools-bearing completion to the loopback port', async () => {
    let url = ''
    let body: Record<string, unknown> = {}
    const result = await runGenerationSelfTest(async (u, init) => {
      url = String(u)
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return new Response('{"choices":[]}', { status: 200 })
    }, 8837)
    expect(result).toEqual({ kind: 'ok' })
    expect(url).toBe('http://127.0.0.1:8837/v1/chat/completions')
    expect(Array.isArray(body.tools)).toBe(true)
    expect(body.max_tokens).toBe(4)
  })

  it('reports a definitive HTTP failure with the response detail', async () => {
    const result = await runGenerationSelfTest(
      async () => new Response('tools param requires --jinja flag', { status: 500 }),
      8837,
    )
    expect(result.kind).toBe('failed')
    if (result.kind === 'failed') {
      expect(result.message).toContain('HTTP 500')
      expect(result.message).toContain('--jinja')
    }
  })

  it("defers when the connection dies — never a false 'ok' racing the exit handler", async () => {
    // Live repro: a segfaulting build killed the connection mid-self-test;
    // treating that as success briefly reported 'running' before the exit
    // handler recorded the crash. A connection failure must defer.
    const result = await runGenerationSelfTest(async () => {
      throw new TypeError('fetch failed')
    }, 8837)
    expect(result).toEqual({ kind: 'defer' })
  })
})

describe('Hugging Face fetch plumbing', () => {
  it('searchHf hits the models API with the gguf filter and parses hits', async () => {
    let requested = ''
    const manager = makeManager(async (url) => {
      requested = String(url)
      return new Response(JSON.stringify([{ id: 'owner/repo-GGUF', downloads: 3, likes: 1, lastModified: 'now' }]))
    })
    const hits = await manager.searchHf('qwen')
    expect(requested).toContain('https://huggingface.co/api/models?')
    expect(requested).toContain('filter=gguf')
    expect(requested).toContain('search=qwen')
    expect(hits).toHaveLength(1)
  })

  it('listHfFiles validates the repo id and surfaces HTTP failures', async () => {
    const manager = makeManager(async () => new Response('x', { status: 500 }))
    await expect(manager.listHfFiles('bad id')).rejects.toThrow('invalid repo id')
    await expect(manager.listHfFiles('owner/repo')).rejects.toThrow('HTTP 500')
  })
})
