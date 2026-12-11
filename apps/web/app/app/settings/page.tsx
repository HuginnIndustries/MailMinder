"use client"

import { useCallback, useEffect, useState } from 'react'
import { Check, Loader2, RefreshCw, Save, Sparkles } from 'lucide-react'
import { toast } from 'sonner'

import {
  ApiError,
  getSettings,
  putSettings,
  runSync,
  seedDemo,
  type SyncResultView,
} from '@/lib/api'
import { SETTINGS_SECRET_MASK } from '@mailminder/shared'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { LlamaCppCard } from './llamacpp-card'

/**
 * Provider presets for the AI model card. Every entry is an
 * OpenAI-compatible endpoint; picking one prefills the base URL and shows a
 * sensible model placeholder. "custom" keeps the raw provider id editable
 * for proxies like LiteLLM.
 */
const PROVIDER_PRESETS = [
  { value: 'llamacpp', label: 'llama.cpp — built-in local server', baseUrl: 'http://127.0.0.1:8837/v1', modelHint: 'local' },
  { value: 'ollama', label: 'Ollama — local', baseUrl: 'http://127.0.0.1:11434/v1', modelHint: 'llama3.1' },
  { value: 'lmstudio', label: 'LM Studio — local', baseUrl: 'http://127.0.0.1:1234/v1', modelHint: 'loaded model name' },
  { value: 'openai', label: 'OpenAI — cloud', baseUrl: 'https://api.openai.com/v1', modelHint: 'gpt-4o-mini' },
  { value: 'openrouter', label: 'OpenRouter — cloud', baseUrl: 'https://openrouter.ai/api/v1', modelHint: 'meta-llama/llama-3.3-70b-instruct' },
  { value: 'custom', label: 'Custom — any OpenAI-compatible endpoint', baseUrl: '', modelHint: '' },
] as const

interface ImapForm {
  host: string
  port: string
  tls: 'implicit' | 'starttls' | 'none'
  user: string
  pass: string
  folders: string
}

interface LlmForm {
  provider: string
  baseUrl: string
  model: string
  apiKey: string
  contextWindow: string
}

interface ImapStatus {
  configured: boolean
  connected: boolean
  error: string | null
}

export default function SettingsPage() {
  const [imap, setImap] = useState<ImapForm>({ host: '', port: '993', tls: 'implicit', user: '', pass: '', folders: '' })
  const [llm, setLlm] = useState<LlmForm>({ provider: 'llamacpp', baseUrl: '', model: '', apiKey: '', contextWindow: '' })

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [savingImap, setSavingImap] = useState(false)
  const [savingLlm, setSavingLlm] = useState(false)
  const [imapStatus, setImapStatus] = useState<ImapStatus | null>(null)

  const [syncing, setSyncing] = useState(false)
  const [syncResult, setSyncResult] = useState<SyncResultView | null>(null)

  const [confirmSeed, setConfirmSeed] = useState(false)
  const [seeding, setSeeding] = useState(false)

  useEffect(() => {
    let active = true
    const load = async () => {
      try {
        const s = await getSettings()
        if (!active) return
        // Never prefill secrets: the server returns the mask sentinel when a
        // value is stored, and sending it back would overwrite the real one.
        setImap({
          host: s.imap_host ?? '',
          port: s.imap_port !== undefined ? String(s.imap_port) : '993',
          tls: s.imap_tls ?? 'implicit',
          user: s.imap_user ?? '',
          pass: s.imap_pass === SETTINGS_SECRET_MASK ? '' : (s.imap_pass ?? ''),
          folders: (s.imap_folders ?? []).join(', '),
        })
        setLlm({
          provider: s.llm_provider ?? 'llamacpp',
          baseUrl: s.llm_base_url ?? '',
          model: s.llm_model ?? '',
          apiKey: s.llm_api_key === SETTINGS_SECRET_MASK ? '' : (s.llm_api_key ?? ''),
          contextWindow: s.llm_context_window ?? '',
        })
      } catch (err) {
        if (!active) return
        setLoadError(err instanceof ApiError ? err.message : 'Failed to load settings')
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [])

  const saveImap = useCallback(async () => {
    setSavingImap(true)
    try {
      const patch: Record<string, unknown> = {
        imap_host: imap.host.trim(),
        imap_tls: imap.tls,
        imap_user: imap.user.trim(),
        imap_folders: imap.folders
          .split(',')
          .map((f) => f.trim())
          .filter((f) => f !== ''),
      }
      const port = Number(imap.port)
      if (imap.port.trim() !== '' && Number.isFinite(port) && port > 0 && port <= 65535) {
        patch.imap_port = Math.round(port)
      }
      // Only send the password when the user typed a new one; an empty (or
      // masked) value keeps the stored password untouched.
      const pass = imap.pass.trim()
      if (pass !== '' && pass !== SETTINGS_SECRET_MASK) patch.imap_pass = pass
      const res = await putSettings(patch)
      setImapStatus(res.imap)
      toast.success(res.agentRestarted ? 'IMAP settings saved — agent restarted' : 'IMAP settings saved')
      if (res.imap.error !== null) toast.error(`IMAP check: ${res.imap.error}`)
      if (pass !== '') setImap((f) => ({ ...f, pass: '' }))
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to save IMAP settings')
    } finally {
      setSavingImap(false)
    }
  }, [imap])

  const saveLlm = useCallback(async () => {
    setSavingLlm(true)
    try {
      const patch: Record<string, unknown> = {
        llm_base_url: llm.baseUrl.trim(),
        // Always sent: '' clears the declaration back to the env/default.
        llm_context_window: llm.contextWindow.trim(),
      }
      // The server rejects empty provider/model ids; blank keeps the stored
      // value (which itself falls back to the built-in default).
      if (llm.provider.trim() !== '') patch.llm_provider = llm.provider.trim()
      if (llm.model.trim() !== '') patch.llm_model = llm.model.trim()
      // Only send the key when the user typed a new one; an empty (or
      // masked) value keeps the stored key untouched.
      const apiKey = llm.apiKey.trim()
      if (apiKey !== '' && apiKey !== SETTINGS_SECRET_MASK) patch.llm_api_key = apiKey
      const res = await putSettings(patch)
      toast.success(res.agentRestarted ? 'AI model saved — agent restarted' : 'AI model saved')
      if (apiKey !== '') setLlm((f) => ({ ...f, apiKey: '' }))
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to save AI model settings')
    } finally {
      setSavingLlm(false)
    }
  }, [llm])

  const sync = useCallback(async () => {
    setSyncing(true)
    setSyncResult(null)
    try {
      const res = await runSync()
      setSyncResult(res.result)
      toast.success(
        `Sync complete — ${res.result.newMessages} new message${res.result.newMessages === 1 ? '' : 's'} in ${(res.result.durationMs / 1000).toFixed(1)}s`,
      )
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Sync failed')
    } finally {
      setSyncing(false)
    }
  }, [])

  const seed = useCallback(async () => {
    setConfirmSeed(false)
    setSeeding(true)
    try {
      const res = await seedDemo()
      toast.success(`Seeded ${res.seeded} demo messages`)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Seeding failed')
    } finally {
      setSeeding(false)
    }
  }, [])

  if (loading) {
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <Skeleton className="h-9 w-40" />
        <div className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-96" />
          <Skeleton className="h-96" />
        </div>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <h1 className="text-lg font-semibold tracking-tight">Settings</h1>

      {loadError !== null && (
        <Alert variant="destructive">
          <AlertTitle>Could not load settings</AlertTitle>
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Built-in local AI runtime */}
        <LlamaCppCard
          onAdopted={(route) =>
            setLlm((f) => ({ ...f, provider: route.provider, baseUrl: route.baseUrl, model: route.model }))
          }
        />

        {/* IMAP card */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Mailbox (IMAP)</CardTitle>
            <CardDescription>Connection to your mail server.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2 space-y-1.5">
                <Label htmlFor="imap-host" className="text-xs">
                  Host
                </Label>
                <Input
                  id="imap-host"
                  value={imap.host}
                  onChange={(e) => setImap((f) => ({ ...f, host: e.target.value }))}
                  placeholder="imap.example.com"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="imap-port" className="text-xs">
                  Port
                </Label>
                <Input
                  id="imap-port"
                  type="number"
                  min={1}
                  max={65535}
                  value={imap.port}
                  onChange={(e) => setImap((f) => ({ ...f, port: e.target.value }))}
                  placeholder="993"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="imap-tls" className="text-xs">
                  TLS
                </Label>
                <Select
                  value={imap.tls}
                  onValueChange={(v) => setImap((f) => ({ ...f, tls: v as ImapForm['tls'] }))}
                >
                  <SelectTrigger id="imap-tls">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="implicit">SSL/TLS (implicit)</SelectItem>
                    <SelectItem value="starttls">STARTTLS</SelectItem>
                    <SelectItem value="none">None (not recommended)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="imap-user" className="text-xs">
                  User
                </Label>
                <Input
                  id="imap-user"
                  value={imap.user}
                  onChange={(e) => setImap((f) => ({ ...f, user: e.target.value }))}
                  placeholder="you@example.com"
                  autoComplete="username"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="imap-pass" className="text-xs">
                Password / app password
              </Label>
              <Input
                id="imap-pass"
                type="password"
                value={imap.pass}
                onChange={(e) => setImap((f) => ({ ...f, pass: e.target.value }))}
                placeholder="leave blank to keep current"
                autoComplete="new-password"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="imap-folders" className="text-xs">
                Folders to sync
              </Label>
              <Input
                id="imap-folders"
                value={imap.folders}
                onChange={(e) => setImap((f) => ({ ...f, folders: e.target.value }))}
                placeholder="INBOX, Sent, Archive"
              />
            </div>

            {imapStatus !== null &&
              (imapStatus.connected ? (
                <p className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
                  <Check className="h-3.5 w-3.5" aria-hidden /> Connected to IMAP server
                </p>
              ) : (
                <Alert variant="default" className="text-xs">
                  <AlertTitle className="text-xs">
                    IMAP {imapStatus.configured ? 'not connected' : 'not configured'}
                  </AlertTitle>
                  {imapStatus.error !== null && <AlertDescription>{imapStatus.error}</AlertDescription>}
                </Alert>
              ))}

            {syncResult !== null && (
              <div className="rounded-md border bg-muted/30 p-3 text-xs">
                <p className="mb-2 font-medium text-sm">
                  {syncResult.newMessages} new message{syncResult.newMessages === 1 ? '' : 's'} in{' '}
                  {(syncResult.durationMs / 1000).toFixed(1)}s
                </p>
                <div className="space-y-1">
                  {syncResult.folders.map((f) => (
                    <div key={f.folder} className="flex items-center justify-between gap-2">
                      <span className="truncate">{f.folder}</span>
                      {f.error !== null ? (
                        <span className="shrink-0 text-destructive">{f.error}</span>
                      ) : (
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                          {f.fetched} fetched · {f.stored} stored
                          {f.parseFailures !== undefined && f.parseFailures > 0
                            ? ` · ${f.parseFailures} failed to parse`
                            : ''}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
          <CardFooter className="flex flex-wrap gap-2">
            <Button onClick={() => void saveImap()} disabled={savingImap}>
              {savingImap ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Save className="h-4 w-4" aria-hidden />}
              Save
            </Button>
            <Button variant="outline" onClick={() => void sync()} disabled={syncing}>
              {syncing ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              ) : (
                <RefreshCw className="h-4 w-4" aria-hidden />
              )}
              {syncing ? 'Syncing…' : 'Sync now'}
            </Button>
          </CardFooter>
        </Card>

        {/* AI model card */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">AI model</CardTitle>
            <CardDescription>
              Pick any OpenAI-compatible endpoint — the built-in llama.cpp server, a local
              runtime like Ollama or LM Studio, or a cloud provider. Changing these settings
              restarts the AI runtime; open agent chats are reset (logs are kept on disk).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="llm-provider" className="text-xs">
                Provider
              </Label>
              <Select
                value={PROVIDER_PRESETS.some((p) => p.value === llm.provider) ? llm.provider : 'custom'}
                onValueChange={(v) => {
                  const preset = PROVIDER_PRESETS.find((p) => p.value === v)
                  if (preset === undefined) return
                  setLlm((f) => ({
                    ...f,
                    provider: preset.value,
                    // Prefill the endpoint; a custom pick keeps what's there.
                    baseUrl: preset.value === 'custom' ? f.baseUrl : preset.baseUrl,
                    model: preset.value === 'custom' ? f.model : '',
                  }))
                }}
              >
                <SelectTrigger id="llm-provider">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROVIDER_PRESETS.map((p) => (
                    <SelectItem key={p.value} value={p.value}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {!PROVIDER_PRESETS.some((p) => p.value === llm.provider && p.value !== 'custom') && (
              <div className="space-y-1.5">
                <Label htmlFor="llm-provider-id" className="text-xs">
                  Provider id
                </Label>
                <Input
                  id="llm-provider-id"
                  value={llm.provider}
                  onChange={(e) => setLlm((f) => ({ ...f, provider: e.target.value }))}
                  placeholder="custom"
                />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="llm-base-url" className="text-xs">
                Base URL
              </Label>
              <Input
                id="llm-base-url"
                value={llm.baseUrl}
                onChange={(e) => setLlm((f) => ({ ...f, baseUrl: e.target.value }))}
                placeholder={PROVIDER_PRESETS.find((p) => p.value === llm.provider)?.baseUrl || 'https://api.example.com/v1'}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="llm-model" className="text-xs">
                Model
              </Label>
              <Input
                id="llm-model"
                value={llm.model}
                onChange={(e) => setLlm((f) => ({ ...f, model: e.target.value }))}
                placeholder={PROVIDER_PRESETS.find((p) => p.value === llm.provider)?.modelHint || 'model id'}
              />
              {llm.provider === 'llamacpp' && (
                <p className="text-xs text-muted-foreground">
                  The built-in server answers as whatever model it has loaded — manage it in the
                  Local AI card above, or use its &ldquo;Use as AI model&rdquo; button to fill this in.
                </p>
              )}
              {llm.provider === 'ollama' && (
                <p className="text-xs text-muted-foreground">
                  Requires a separately running Ollama install (ollama.com); pull models with{' '}
                  <code>ollama pull</code>.
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="llm-api-key" className="text-xs">
                API key
              </Label>
              <Input
                id="llm-api-key"
                type="password"
                value={llm.apiKey}
                onChange={(e) => setLlm((f) => ({ ...f, apiKey: e.target.value }))}
                placeholder="leave blank to keep current"
                autoComplete="off"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="llm-context-window" className="text-xs">
                Context window (tokens)
              </Label>
              <Input
                id="llm-context-window"
                inputMode="numeric"
                value={llm.contextWindow}
                onChange={(e) => setLlm((f) => ({ ...f, contextWindow: e.target.value.replace(/\D/g, '') }))}
                placeholder="auto"
              />
              <p className="text-xs text-muted-foreground">
                Declared context capacity for this model. Proxies like LiteLLM do not advertise it —
                set it (e.g. 131072) so long agent sessions budget correctly; blank uses the default.
              </p>
            </div>
          </CardContent>
          <CardFooter>
            <Button onClick={() => void saveLlm()} disabled={savingLlm}>
              {savingLlm ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Save className="h-4 w-4" aria-hidden />}
              Save
            </Button>
          </CardFooter>
        </Card>

        {/* Danger / demo card */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Demo &amp; danger zone</CardTitle>
            <CardDescription>
              Seed a small demo mailbox. Only works while your mailbox is empty.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              variant="outline"
              onClick={() => setConfirmSeed(true)}
              disabled={seeding}
              className="w-full sm:w-auto"
            >
              {seeding ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Sparkles className="h-4 w-4" aria-hidden />}
              Seed demo mailbox
            </Button>
          </CardContent>
        </Card>
      </div>

      <AlertDialog open={confirmSeed} onOpenChange={setConfirmSeed}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Seed the demo mailbox?</AlertDialogTitle>
            <AlertDialogDescription>
              This downloads a small set of demo messages. It only works while your mailbox is empty —
              existing messages are left untouched.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void seed()}>Seed</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
