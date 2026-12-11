"use client"

/**
 * Settings card for the built-in llama.cpp runtime: shows binary/server
 * state, manages the local GGUF library, and downloads models from
 * Hugging Face with live progress. Polls /api/llamacpp/status while
 * anything is in flight (download running, server starting).
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Check,
  Cpu,
  Download,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import { toast } from 'sonner'

import {
  ApiError,
  cancelLlamaDownload,
  deleteLlamaModel,
  getLlamaStatus,
  listLlamaFiles,
  putSettings,
  searchLlamaModels,
  startLlamaDownload,
  startLlamaServer,
  stopLlamaServer,
  type LlamaHfFile,
  type LlamaHfModel,
  type LlamaStatus,
} from '@/lib/api'
import { formatBytes } from '@/lib/format'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { Separator } from '@/components/ui/separator'

function modelStem(file: string): string {
  return file.replace(/\.gguf$/i, '')
}

/** Curated first-model suggestions shown before any search. */
const STARTER_MODELS = [
  { repo: 'Qwen/Qwen2.5-3B-Instruct-GGUF', note: 'fast starter · ~2 GB' },
  { repo: 'Qwen/Qwen2.5-7B-Instruct-GGUF', note: 'stronger · ~5 GB' },
  { repo: 'bartowski/Meta-Llama-3.1-8B-Instruct-GGUF', note: 'popular 8B · ~5 GB' },
] as const

const SERVER_BADGE: Record<string, { label: string; className: string }> = {
  stopped: { label: 'stopped', className: 'bg-muted text-muted-foreground' },
  starting: { label: 'starting…', className: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' },
  running: { label: 'running', className: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' },
  error: { label: 'error', className: 'bg-destructive/15 text-destructive' },
}

export function LlamaCppCard({ onAdopted }: { onAdopted: (route: { provider: string; baseUrl: string; model: string }) => void }) {
  const [status, setStatus] = useState<LlamaStatus | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [results, setResults] = useState<LlamaHfModel[] | null>(null)
  const [selectedRepo, setSelectedRepo] = useState<string | null>(null)
  const [files, setFiles] = useState<LlamaHfFile[] | null>(null)
  const [loadingFiles, setLoadingFiles] = useState(false)

  const [busy, setBusy] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)

  const refresh = useCallback(async () => {
    try {
      const s = await getLlamaStatus()
      setStatus(s)
      setLoadError(null)
      return s
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : 'Failed to load local AI status')
      return null
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Poll while something is moving: an active download or a starting server.
  useEffect(() => {
    const active =
      status !== null &&
      (status.server.state === 'starting' || status.downloads.some((d) => d.status === 'downloading'))
    if (active && timer.current === null) {
      timer.current = setInterval(() => void refresh(), 2500)
    }
    if (!active && timer.current !== null) {
      clearInterval(timer.current)
      timer.current = null
    }
    return () => {
      if (timer.current !== null) {
        clearInterval(timer.current)
        timer.current = null
      }
    }
  }, [status, refresh])

  const search = useCallback(async () => {
    const q = query.trim()
    if (q === '') return
    setSearching(true)
    setSelectedRepo(null)
    setFiles(null)
    try {
      const res = await searchLlamaModels(q)
      setResults(res.models)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Hugging Face search failed')
    } finally {
      setSearching(false)
    }
  }, [query])

  const openRepo = useCallback(async (repo: string) => {
    setSelectedRepo(repo)
    setFiles(null)
    setLoadingFiles(true)
    try {
      const res = await listLlamaFiles(repo)
      setFiles(res.files)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not list repo files')
      setSelectedRepo(null)
    } finally {
      setLoadingFiles(false)
    }
  }, [])

  const download = useCallback(
    async (repo: string, file: string) => {
      try {
        await startLlamaDownload(repo, file)
        toast.success(`Downloading ${file.split('/').pop() ?? file}`)
        await refresh()
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : 'Download failed to start')
      }
    },
    [refresh],
  )

  const start = useCallback(
    async (file: string) => {
      setBusy(`start:${file}`)
      try {
        await startLlamaServer(file)
        toast.success('Model server starting — it will report "running" once the model is loaded')
        await refresh()
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : 'Could not start the model server')
      } finally {
        setBusy(null)
      }
    },
    [refresh],
  )

  const stop = useCallback(async () => {
    setBusy('stop')
    try {
      await stopLlamaServer()
      await refresh()
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not stop the model server')
    } finally {
      setBusy(null)
    }
  }, [refresh])

  const remove = useCallback(
    async (file: string) => {
      setBusy(`delete:${file}`)
      try {
        await deleteLlamaModel(file)
        toast.success(`Deleted ${file}`)
        await refresh()
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : 'Delete failed')
      } finally {
        setBusy(null)
      }
    },
    [refresh],
  )

  const adopt = useCallback(async () => {
    if (status === null || status.server.model === null) return
    setBusy('adopt')
    const route = {
      provider: 'llamacpp',
      baseUrl: `http://127.0.0.1:${status.server.port}/v1`,
      model: modelStem(status.server.model),
    }
    try {
      await putSettings({
        llm_provider: route.provider,
        llm_base_url: route.baseUrl,
        llm_model: route.model,
      })
      onAdopted(route)
      toast.success('MailMinder now uses your local llama.cpp server')
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not switch the AI model')
    } finally {
      setBusy(null)
    }
  }, [status, onAdopted])

  const server = status?.server
  const badge = SERVER_BADGE[server?.state ?? 'stopped']

  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Cpu className="h-4 w-4" aria-hidden /> Local AI (llama.cpp)
            </CardTitle>
            <CardDescription>
              Run models on this machine with the built-in llama.cpp server — no cloud account, no
              other apps. Download GGUF models straight from Hugging Face.
            </CardDescription>
          </div>
          <Button variant="ghost" size="sm" onClick={() => void refresh()}>
            <RefreshCw className="h-4 w-4" aria-hidden /> Refresh
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {loadError !== null && (
          <Alert variant="destructive">
            <AlertTitle>Local AI status unavailable</AlertTitle>
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        )}

        {status !== null && !status.binary.found && (
          <Alert>
            <AlertTitle>llama.cpp is not installed</AlertTitle>
            <AlertDescription>
              MailMinder could not find the <code>llama-server</code> binary. Install llama.cpp
              (e.g. <code>brew install llama.cpp</code>, <code>winget install llama.cpp</code>, or a
              release build from github.com/ggml-org/llama.cpp) and make sure{' '}
              <code>llama-server</code> is on your PATH — or point{' '}
              <code>MAILMINDER_LLAMA_SERVER</code> at the binary. You can download models below in
              the meantime.
            </AlertDescription>
          </Alert>
        )}

        {/* Server state */}
        {status !== null && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-3">
            <Badge variant="secondary" className={badge.className}>
              {badge.label}
            </Badge>
            <span className="text-sm">
              {server?.model !== null && server?.model !== undefined ? (
                <>
                  <span className="font-medium">{server.model}</span>
                  <span className="text-muted-foreground"> on 127.0.0.1:{server.port}</span>
                </>
              ) : (
                <span className="text-muted-foreground">No model server running</span>
              )}
            </span>
            <div className="ml-auto flex gap-2">
              {server !== undefined && server.state === 'running' && (
                <Button size="sm" onClick={() => void adopt()} disabled={busy === 'adopt'}>
                  {busy === 'adopt' ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  ) : (
                    <Check className="h-4 w-4" aria-hidden />
                  )}
                  Use as AI model
                </Button>
              )}
              {server !== undefined && server.state !== 'stopped' && (
                <Button size="sm" variant="outline" onClick={() => void stop()} disabled={busy === 'stop'}>
                  <Square className="h-4 w-4" aria-hidden /> Stop
                </Button>
              )}
            </div>
            {server?.state === 'error' && server.error !== null && (
              <div className="w-full space-y-1">
                <p className="text-xs text-destructive">{server.error}</p>
                <p className="text-xs text-muted-foreground">
                  If this keeps happening, your llama.cpp install may be too old or broken —
                  current releases are at github.com/ggml-org/llama.cpp. Machine-specific flags
                  (e.g. <code>-ngl 0</code> to force CPU) can be set via{' '}
                  <code>MAILMINDER_LLAMA_ARGS</code>.
                </p>
              </div>
            )}
          </div>
        )}

        {/* Active downloads */}
        {status !== null && status.downloads.length > 0 && (
          <div className="space-y-2">
            {status.downloads.map((d) => (
              <div key={d.id} className="rounded-md border p-3">
                <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
                  <span className="truncate font-medium">{d.file.split('/').pop()}</span>
                  {d.status === 'downloading' ? (
                    <span className="flex shrink-0 items-center gap-2 tabular-nums text-muted-foreground">
                      {formatBytes(d.receivedBytes)}
                      {d.totalBytes > 0 ? ` / ${formatBytes(d.totalBytes)}` : ''}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6"
                        onClick={() => void cancelLlamaDownload(d.id).then(() => refresh())}
                        aria-label="Cancel download"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden />
                      </Button>
                    </span>
                  ) : (
                    <span
                      className={
                        d.status === 'done'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : d.status === 'error'
                            ? 'text-destructive'
                            : 'text-muted-foreground'
                      }
                    >
                      {d.status === 'done' ? 'complete' : d.status}
                      {d.error !== null ? ` — ${d.error}` : ''}
                    </span>
                  )}
                </div>
                {d.status === 'downloading' && (
                  <Progress value={d.totalBytes > 0 ? (d.receivedBytes / d.totalBytes) * 100 : undefined} />
                )}
              </div>
            ))}
          </div>
        )}

        {/* Local library */}
        <div>
          <h3 className="mb-2 text-sm font-medium">Downloaded models</h3>
          {status !== null && status.models.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No models yet — search Hugging Face below. A 4–8&nbsp;GB Q4 model of an 8B-class
              instruct model is a good start.
            </p>
          ) : (
            <div className="space-y-1.5">
              {status?.models.map((m) => (
                <div key={m.file} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{m.file}</p>
                    <p className="text-xs tabular-nums text-muted-foreground">{formatBytes(m.sizeBytes)}</p>
                  </div>
                  <div className="flex shrink-0 gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void start(m.file)}
                      disabled={
                        busy !== null ||
                        (status.server.model === m.file &&
                          (status.server.state === 'running' || status.server.state === 'starting'))
                      }
                    >
                      {busy === `start:${m.file}` ? (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                      ) : (
                        <Play className="h-4 w-4" aria-hidden />
                      )}
                      {status.server.model === m.file &&
                      (status.server.state === 'running' || status.server.state === 'starting')
                        ? 'Loaded'
                        : 'Start'}
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8"
                      onClick={() => void remove(m.file)}
                      disabled={
                        busy !== null ||
                        (status.server.model === m.file &&
                          (status.server.state === 'running' || status.server.state === 'starting'))
                      }
                      aria-label={`Delete ${m.file}`}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <Separator />

        {/* Hugging Face search */}
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Get models from Hugging Face</h3>
          <div className="flex gap-2">
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void search()
              }}
              placeholder="Search GGUF models, e.g. qwen2.5 7b instruct"
            />
            <Button variant="outline" onClick={() => void search()} disabled={searching}>
              {searching ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              ) : (
                <Search className="h-4 w-4" aria-hidden />
              )}
              Search
            </Button>
          </div>

          {results === null && selectedRepo === null && (
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">
                Not sure where to start? These are solid choices — pick a <code>Q4_K_M</code> file:
              </p>
              {STARTER_MODELS.map((m) => (
                <button
                  key={m.repo}
                  type="button"
                  onClick={() => void openRepo(m.repo)}
                  className="flex w-full items-center justify-between gap-2 rounded-md border border-dashed px-3 py-2 text-left transition-colors hover:bg-accent"
                >
                  <span className="truncate text-sm font-medium">{m.repo}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{m.note}</span>
                </button>
              ))}
            </div>
          )}

          {results !== null && results.length === 0 && (
            <p className="text-xs text-muted-foreground">No GGUF repos matched that search.</p>
          )}

          {results !== null && results.length > 0 && selectedRepo === null && (
            <div className="max-h-64 space-y-1.5 overflow-y-auto">
              {results.map((r) => (
                <button
                  key={r.repo}
                  type="button"
                  onClick={() => void openRepo(r.repo)}
                  className="flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left transition-colors hover:bg-accent"
                >
                  <span className="truncate text-sm font-medium">{r.repo}</span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {r.downloads.toLocaleString()} downloads
                  </span>
                </button>
              ))}
            </div>
          )}

          {selectedRepo !== null && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className="truncate text-xs font-medium text-muted-foreground">{selectedRepo}</p>
                <Button variant="ghost" size="sm" onClick={() => setSelectedRepo(null)}>
                  Back to results
                </Button>
              </div>
              {loadingFiles && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden />}
              {files !== null && files.length === 0 && (
                <p className="text-xs text-muted-foreground">No .gguf files in this repo.</p>
              )}
              {files !== null && (
                <div className="max-h-64 space-y-1.5 overflow-y-auto">
                  {files.map((f) => (
                    <div key={f.path} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm">{f.path}</p>
                        <p className="text-xs tabular-nums text-muted-foreground">{formatBytes(f.sizeBytes)}</p>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="shrink-0"
                        onClick={() => void download(selectedRepo, f.path)}
                      >
                        <Download className="h-4 w-4" aria-hidden /> Download
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
