"use client"

import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import {
  Archive,
  ArrowLeft,
  Check,
  Flag,
  Loader2,
  Paperclip,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'

import {
  ApiError,
  applyMailActions,
  createSession,
  readEmail,
  sendSessionMessage,
  summarizePrompt,
} from '@/lib/api'
import type { MailActionKind, MailEmail, MailSummary } from '@mailminder/shared'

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
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

import { CATEGORY_BADGE_CLASS, formatBytes, formatDate, timeAgo } from '@/lib/format'
import { cn } from '@/lib/utils'

const SUMMARY_SESSION_KEY = 'mailminder_summary_session'

export default function MessagePage() {
  const params = useParams<{ id: string }>()
  const id = params?.id
  const router = useRouter()

  const [data, setData] = useState<{ email: MailEmail; summary: MailSummary | null } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  // AI summary streaming state
  const [aiRunning, setAiRunning] = useState(false)
  const [aiLines, setAiLines] = useState<string[]>([])
  const [aiText, setAiText] = useState('')
  const [aiError, setAiError] = useState<string | null>(null)
  const toolNames = useRef(new Map<string, string>())
  const abortRef = useRef<AbortController | null>(null)

  const load = useCallback(async () => {
    if (id === undefined) return
    try {
      setData(await readEmail(id))
      setError(null)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load this message')
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    void load()
  }, [load])

  // Abort an in-flight AI summary stream if the page is left mid-turn.
  useEffect(() => {
    return () => abortRef.current?.abort()
  }, [])

  const act = useCallback(
    async (action: MailActionKind) => {
      if (id === undefined) return
      setBusy(true)
      try {
        const res = await applyMailActions([{ ids: [id], action }])
        const failed = res.results.filter((r) => !r.applied)
        if (failed.length > 0) {
          toast.error(failed[0]?.error ?? 'Action failed')
          return
        }
        if (action === 'delete') {
          setConfirmDelete(false)
          router.push('/app/inbox')
          return
        }
        await load()
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : 'Action failed')
      } finally {
        setBusy(false)
      }
    },
    [id, load, router],
  )

  const ensureSession = async (): Promise<string> => {
    const existing = window.localStorage.getItem(SUMMARY_SESSION_KEY)
    if (existing !== null && existing !== '') return existing
    const res = await createSession()
    window.localStorage.setItem(SUMMARY_SESSION_KEY, res.id)
    return res.id
  }

  const summarize = async () => {
    if (id === undefined || aiRunning) return
    setAiRunning(true)
    setAiLines([])
    setAiText('')
    setAiError(null)
    toolNames.current.clear()
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const sessionId = await ensureSession()
      await sendSessionMessage(sessionId, summarizePrompt(id), (event) => {
        switch (event.type) {
          case 'tool-call':
            toolNames.current.set(event.callId, event.name)
            setAiLines((prev) => [...prev, `→ ${event.name}`])
            break
          case 'tool-result': {
            const name = toolNames.current.get(event.callId) ?? 'tool'
            setAiLines((prev) => [...prev, event.isError ? `✗ ${name} failed` : `✓ ${name}`])
            break
          }
          case 'text':
            setAiText((prev) => prev + event.text)
            break
          case 'message':
            setAiText(event.text)
            break
          case 'error':
            setAiError(event.message)
            toast.error(event.message)
            break
          case 'start':
          case 'turn-end':
            break
        }
      }, controller.signal)
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        // The summary was aborted (e.g. the page was left) — nothing to report.
        return
      }
      const message = err instanceof ApiError ? err.message : 'Summarization failed'
      setAiError(message)
      toast.error(message)
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      setAiRunning(false)
      // Pick up the persisted summary once the turn has settled.
      void load()
    }
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-5xl space-y-4">
        <Skeleton className="h-9 w-2/3" />
        <Skeleton className="h-6 w-1/3" />
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
          <Skeleton className="h-72" />
          <Skeleton className="h-72" />
        </div>
      </div>
    )
  }

  if (error !== null || data === null) {
    return (
      <div className="mx-auto max-w-5xl">
        <Button variant="ghost" size="sm" className="mb-3 -ml-2" onClick={() => router.push('/app/inbox')}>
          <ArrowLeft className="h-4 w-4" aria-hidden /> Back to inbox
        </Button>
        <Alert variant="destructive">
          <AlertTitle>Could not load this message</AlertTitle>
          <AlertDescription>{error ?? 'Unknown error'}</AlertDescription>
        </Alert>
      </div>
    )
  }

  const { email, summary } = data

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button
          variant="ghost"
          size="icon"
          className="-ml-2 h-8 w-8"
          onClick={() => router.push('/app/inbox')}
          aria-label="Back to inbox"
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <h1 className="min-w-0 flex-1 truncate text-lg font-semibold tracking-tight" title={email.subject}>
          {email.subject !== '' ? email.subject : '(no subject)'}
        </h1>
        <div className="flex shrink-0 items-center gap-1.5">
          <Badge variant="secondary">{email.folder}</Badge>
          {email.category !== null && (
            <Badge variant="outline" className={CATEGORY_BADGE_CLASS[email.category]}>
              {email.category}
            </Badge>
          )}
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        {/* Message */}
        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-sm font-medium">{email.senderName ?? email.sender}</span>
                  <span className="text-xs text-muted-foreground">&lt;{email.sender}&gt;</span>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
                  <span>To: {email.to}</span>
                  {email.cc !== '' && <span>Cc: {email.cc}</span>}
                  <span>{formatDate(email.receivedAt)}</span>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {email.bodyText !== '' ? (
                <p className="whitespace-pre-wrap text-sm leading-relaxed">{email.bodyText}</p>
              ) : (
                <p className="text-sm italic text-muted-foreground">No text content in this message.</p>
              )}
            </CardContent>
          </Card>

          {email.attachments.length > 0 && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <Paperclip className="h-4 w-4" aria-hidden />
                  Attachments ({email.attachments.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-2">
                {email.attachments.map((a, i) => (
                  <div
                    key={`${a.filename}-${a.size}-${i}`}
                    className="flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Paperclip className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="truncate" title={a.filename}>
                        {a.filename}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">{formatBytes(a.size)}</span>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void act('archive')}>
              <Archive className="h-4 w-4" aria-hidden /> Archive
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              className="text-destructive hover:text-destructive"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 className="h-4 w-4" aria-hidden /> Move to Trash
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void act(email.flagged ? 'unflag' : 'flag')}
            >
              <Flag className={cn('h-4 w-4', email.flagged && 'fill-current text-amber-500')} aria-hidden />
              {email.flagged ? 'Unflag' : 'Flag'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void act(email.unread ? 'read' : 'unread')}
            >
              <Check className="h-4 w-4" aria-hidden />
              {email.unread ? 'Mark read' : 'Mark unread'}
            </Button>
          </div>
        </div>

        {/* AI summary panel */}
        <Card className="h-fit">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <Sparkles className="h-4 w-4" aria-hidden /> AI Summary
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {aiRunning && (
              <div className="space-y-2" aria-live="polite">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> AI is working…
                </div>
                {aiLines.length > 0 && (
                  <div className="max-h-32 space-y-1 overflow-y-auto rounded-md bg-muted/50 p-2 font-mono text-[11px] text-muted-foreground">
                    {aiLines.map((line, i) => (
                      <div key={i} className="truncate">
                        {line}
                      </div>
                    ))}
                  </div>
                )}
                {aiText !== '' && <p className="text-sm leading-relaxed">{aiText}</p>}
              </div>
            )}

            {!aiRunning && summary !== null && (
              <div className="space-y-2">
                <p className="text-sm leading-relaxed">{summary.summary}</p>
                {summary.highlights.length > 0 && (
                  <ul className="list-disc space-y-1 pl-4 text-sm text-muted-foreground">
                    {summary.highlights.map((h, i) => (
                      <li key={i}>{h}</li>
                    ))}
                  </ul>
                )}
                <p className="text-xs text-muted-foreground">Updated {timeAgo(summary.updatedAt)}</p>
              </div>
            )}

            {!aiRunning && summary === null && aiError === null && (
              <p className="text-sm text-muted-foreground">
                No summary yet. Ask the AI to summarize this message.
              </p>
            )}

            {aiError !== null && (
              <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
                {aiError}
              </p>
            )}

            <Button onClick={() => void summarize()} disabled={aiRunning || busy} className="w-full">
              {aiRunning ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> AI is working…
                </>
              ) : summary !== null ? (
                'Re-summarize'
              ) : (
                'Summarize with AI'
              )}
            </Button>
          </CardContent>
        </Card>
      </div>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Move this message to Trash?</AlertDialogTitle>
            <AlertDialogDescription>
              It will be moved to the local Trash folder, where it can be restored.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => void act('delete')}
            >
              Move to Trash
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
