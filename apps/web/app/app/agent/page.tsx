"use client"

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Bot, Check, Cpu, Loader2, Plus, Send, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'

import {
  ApiError,
  createSession,
  deleteSession,
  getLlamaStatus,
  getOverview,
  listSessions,
  respondApproval,
  sendSessionMessage,
  type AgentStreamEvent,
  type SessionInfo,
} from '@/lib/api'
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'

import { cn } from '@/lib/utils'

const SUGGESTIONS = ['Clean up my inbox', "What's unread this week?", 'Summarize my finance emails']

const SESSION_IDS_KEY = 'mailminder_session_ids'

/**
 * Chat history lives only in this client's state, so the sidebar only lists
 * sessions this browser created (tracked by id in localStorage). Sessions
 * from other clients or a prior browser would render as empty chats.
 */
function readLocalSessionIds(): Set<string> {
  try {
    const raw = window.localStorage.getItem(SESSION_IDS_KEY)
    if (raw === null) return new Set()
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((x): x is string => typeof x === 'string'))
  } catch {
    return new Set()
  }
}

function writeLocalSessionIds(ids: Set<string>): void {
  window.localStorage.setItem(SESSION_IDS_KEY, JSON.stringify([...ids]))
}

function rememberSessionId(id: string): void {
  const ids = readLocalSessionIds()
  if (ids.has(id)) return
  ids.add(id)
  writeLocalSessionIds(ids)
}

function forgetSessionId(id: string): void {
  const ids = readLocalSessionIds()
  if (!ids.has(id)) return
  ids.delete(id)
  writeLocalSessionIds(ids)
}

interface ToolRow {
  callId: string
  name: string
  args: string
  status: 'pending' | 'ok' | 'error'
  result: string
}

interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  tools: ToolRow[]
  error: string | null
}

export default function AgentPage() {
  const [sessions, setSessions] = useState<SessionInfo[]>([])
  const [sessionsLoading, setSessionsLoading] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [messages, setMessages] = useState<Record<string, ChatMessage[]>>({})
  const [running, setRunning] = useState(false)
  const [streamingId, setStreamingId] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  // One open approval question (destructive mail action awaiting a decision).
  const [pendingApproval, setPendingApproval] = useState<{
    sessionId: string
    callId: string
    toolName: string
    reason: string
  } | null>(null)

  const listRef = useRef<HTMLDivElement | null>(null)
  const msgSeq = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  /**
   * First-run guidance: when the AI route is the built-in llama.cpp server
   * and that server is not running, a turn can only fail with a connect
   * error — say so up front and point at Settings instead.
   */
  const [localAiHint, setLocalAiHint] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    const check = async () => {
      try {
        const overview = await getOverview()
        if (!active) return
        if (overview.llm.provider !== 'llamacpp') {
          setLocalAiHint(null)
          return
        }
        const status = await getLlamaStatus()
        if (!active) return
        if (status.server.state === 'running' || status.server.state === 'starting') {
          setLocalAiHint(null)
        } else if (!status.binary.found) {
          setLocalAiHint(
            'MailMinder is set to use the built-in llama.cpp runtime, but llama.cpp is not installed yet.',
          )
        } else {
          setLocalAiHint('The built-in local AI server is not running, so the agent cannot answer yet.')
        }
      } catch {
        // The shell header already surfaces API reachability problems.
      }
    }
    void check()
    return () => {
      active = false
    }
  }, [])

  const loadSessions = useCallback(async () => {
    try {
      const res = await listSessions()
      const mine = readLocalSessionIds()
      setSessions(res.sessions.filter((s) => mine.has(s.id)))
    } catch {
      // The list stays empty; errors surface when the user sends a message.
    } finally {
      setSessionsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadSessions()
  }, [loadSessions])

  // Abort an in-flight SSE turn if the page is left mid-stream.
  useEffect(() => {
    return () => abortRef.current?.abort()
  }, [])

  // Auto-select the first session once they exist.
  useEffect(() => {
    if (selectedId === null && sessions.length > 0) {
      setSelectedId(sessions[0].id)
    }
  }, [sessions, selectedId])

  const currentMessages = selectedId !== null ? (messages[selectedId] ?? []) : []

  // Keep the conversation scrolled to the newest content.
  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [currentMessages, selectedId, running])

  const newChat = useCallback(async () => {
    try {
      const res = await createSession()
      rememberSessionId(res.id)
      const all = await listSessions()
      const mine = readLocalSessionIds()
      setSessions(all.sessions.filter((s) => mine.has(s.id)))
      setSelectedId(res.id)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to create a session')
    }
  }, [])

  const removeSession = async (sessionId: string) => {
    setConfirmDelete(null)
    try {
      await deleteSession(sessionId)
      forgetSessionId(sessionId)
      toast.success('Session deleted')
      const all = await listSessions()
      const mine = readLocalSessionIds()
      setSessions(all.sessions.filter((s) => mine.has(s.id)))
      setMessages((prev) => {
        const next = { ...prev }
        delete next[sessionId]
        return next
      })
      if (selectedId === sessionId) {
        setSelectedId(all.sessions[0]?.id ?? null)
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to delete the session')
    }
  }

  // Guards against double-answering one question (Esc + button, or the
  // dialog's close firing after an explicit click).
  const answeredCallRef = useRef<string | null>(null)
  const answerApproval = useCallback(
    async (decision: 'allow' | 'deny') => {
      const pending = pendingApproval
      if (pending === null || answeredCallRef.current === pending.callId) return
      answeredCallRef.current = pending.callId
      setPendingApproval(null)
      try {
        await respondApproval(pending.sessionId, pending.callId, decision)
        if (decision === 'deny') toast('Action denied')
      } catch (err) {
        // The question is still open server-side — put the prompt back so the
        // user can retry instead of losing the decision.
        toast.error(err instanceof ApiError ? err.message : 'Failed to send the decision')
        answeredCallRef.current = null
        setPendingApproval(pending)
      }
    },
    [pendingApproval],
  )

  const send = useCallback(
    async (text: string, preferredSessionId?: string) => {
      const body = text.trim()
      if (body === '' || running) return

      let sid = preferredSessionId ?? selectedId
      if (sid === null) {
        // No session yet — create one so the composer always works.
        try {
          const res = await createSession()
          sid = res.id
          rememberSessionId(sid)
          setSelectedId(sid)
        } catch (err) {
          toast.error(err instanceof ApiError ? err.message : 'Failed to create a session')
          return
        }
      }

      setInput('')
      setRunning(true)
      const controller = new AbortController()
      abortRef.current = controller
      const userMsg: ChatMessage = { id: `m${++msgSeq.current}`, role: 'user', text: body, tools: [], error: null }
      const assistantId = `m${++msgSeq.current}`
      const sidFinal = sid
      setMessages((prev) => ({
        ...prev,
        [sidFinal]: [
          ...(prev[sidFinal] ?? []),
          userMsg,
          { id: assistantId, role: 'assistant', text: '', tools: [], error: null },
        ],
      }))
      setStreamingId(assistantId)

      const patchAssistant = (patch: (m: ChatMessage) => ChatMessage) => {
        setMessages((prev) => ({
          ...prev,
          [sidFinal]: (prev[sidFinal] ?? []).map((m) => (m.id === assistantId ? patch(m) : m)),
        }))
      }

      try {
        await sendSessionMessage(sidFinal, body, (event: AgentStreamEvent) => {
          switch (event.type) {
            case 'text':
              patchAssistant((m) => ({ ...m, text: m.text + event.text }))
              break
            case 'message':
              patchAssistant((m) => ({ ...m, text: event.text }))
              break
            case 'tool-call':
              patchAssistant((m) => ({
                ...m,
                tools: [
                  ...m.tools,
                  { callId: event.callId, name: event.name, args: event.arguments, status: 'pending', result: '' },
                ],
              }))
              break
            case 'tool-result':
              patchAssistant((m) => ({
                ...m,
                tools: m.tools.map((t) =>
                  t.callId === event.callId
                    ? { ...t, status: event.isError ? 'error' : 'ok', result: event.text }
                    : t,
                ),
              }))
              // The decision was acted on (allowed → the call ran, denied →
              // the refusal is the result): the prompt is no longer open.
              setPendingApproval((prev) =>
                prev !== null && prev.callId === event.callId ? null : prev,
              )
              break
            case 'approval-request':
              setPendingApproval({
                sessionId: sidFinal,
                callId: event.callId,
                toolName: event.toolName,
                reason: event.reason,
              })
              break
            case 'error':
              patchAssistant((m) => ({ ...m, error: event.message }))
              toast.error(event.message)
              break
            case 'start':
              break
            case 'turn-end':
              // The turn settled; whatever was held is no longer open.
              setPendingApproval((prev) =>
                prev !== null && prev.sessionId === sidFinal ? null : prev,
              )
              break
          }
        }, controller.signal)
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          // The turn was aborted (e.g. the page was left) — nothing to report.
          return
        }
        const message = err instanceof ApiError ? err.message : 'Failed to send the message'
        patchAssistant((m) => ({ ...m, error: message }))
        toast.error(message)
      } finally {
        if (abortRef.current === controller) abortRef.current = null
        setRunning(false)
        setStreamingId(null)
        void loadSessions()
      }
    },
    [running, selectedId, loadSessions],
  )

  return (
    <div className="mx-auto flex h-[calc(100dvh-9rem)] min-h-[420px] max-w-6xl gap-4">
      {/* Session list (md and up) */}
      <aside className="hidden w-56 shrink-0 flex-col overflow-hidden rounded-lg border md:flex">
        <div className="border-b p-2">
          <Button size="sm" className="w-full" onClick={() => void newChat()}>
            <Plus className="h-4 w-4" aria-hidden /> New chat
          </Button>
        </div>
        <div className="flex-1 space-y-0.5 overflow-y-auto p-2">
          {sessionsLoading ? (
            Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-8" />)
          ) : (
            sessions.map((s) => (
              <div key={s.id} className="group flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setSelectedId(s.id)}
                  title={s.id}
                  className={cn(
                    'flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors',
                    s.id === selectedId ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                  )}
                >
                  <Bot className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span className="truncate">Chat {s.id.slice(0, 8)}</span>
                  {s.running && <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden />}
                </button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive"
                  aria-label={`Delete session ${s.id}`}
                  onClick={() => setConfirmDelete(s.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))
          )}
          {!sessionsLoading && sessions.length === 0 && (
            <p className="px-2 py-4 text-xs text-muted-foreground">No sessions yet. Start a new chat.</p>
          )}
        </div>
      </aside>

      {/* Mobile session switcher */}
      <div className="flex w-full shrink-0 flex-col gap-2 md:hidden">
        <div className="flex items-center gap-2">
          <Select value={selectedId ?? 'none'} onValueChange={(v) => (v === 'new' ? void newChat() : setSelectedId(v))}>
            <SelectTrigger className="w-full" aria-label="Select session">
              <SelectValue placeholder="Select a session" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="new">+ New chat</SelectItem>
              {sessions.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  Chat {s.id.slice(0, 8)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="ghost"
            size="icon"
            className="shrink-0 text-muted-foreground hover:text-destructive"
            aria-label="Delete session"
            disabled={selectedId === null}
            onClick={() => selectedId !== null && setConfirmDelete(selectedId)}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Chat pane */}
      <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg border">
        {localAiHint !== null && (
          <Alert className="rounded-none border-x-0 border-t-0">
            <Cpu className="h-4 w-4" aria-hidden />
            <AlertTitle>Local AI is not ready</AlertTitle>
            <AlertDescription>
              {localAiHint}{' '}
              <Link href="/app/settings" className="font-medium underline underline-offset-2">
                Set it up in Settings → Local AI
              </Link>
              , then come back and chat.
            </AlertDescription>
          </Alert>
        )}
        <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto p-4">
          {currentMessages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
              <span className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
                <Bot className="h-6 w-6" aria-hidden />
              </span>
              <div>
                <p className="text-sm font-medium">
                  {selectedId === null ? 'Start a conversation with the agent' : 'This chat is empty'}
                </p>
                <p className="mt-1 max-w-sm text-sm text-muted-foreground">
                  The agent can organize, flag, archive, and summarize your mail.
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {SUGGESTIONS.map((s) => (
                  <Button
                    key={s}
                    variant="outline"
                    size="sm"
                    className="h-auto max-w-64 px-3 py-1.5 text-xs"
                    disabled={running}
                    onClick={() => void send(s)}
                  >
                    {s}
                  </Button>
                ))}
              </div>
            </div>
          ) : (
            currentMessages.map((m) => <MessageBubble key={m.id} message={m} streaming={streamingId === m.id} running={running} />)
          )}
        </div>

        <div className="border-t p-3">
          <div className="flex items-end gap-2">
            <Textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              rows={2}
              placeholder={
                selectedId === null
                  ? 'Message the agent (a new chat is created on send)'
                  : 'Message the agent…'
              }
              aria-label="Message the agent"
              className="min-h-[3rem] resize-none"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void send(input)
                }
              }}
            />
            <Button
              size="icon"
              className="shrink-0"
              aria-label="Send message"
              disabled={running || input.trim() === ''}
              onClick={() => void send(input)}
            >
              {running ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />}
            </Button>
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">Enter to send · Shift+Enter for a new line</p>
        </div>
      </section>

      <AlertDialog open={confirmDelete !== null} onOpenChange={(open) => !open && setConfirmDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this chat?</AlertDialogTitle>
            <AlertDialogDescription>
              The conversation history is discarded. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (confirmDelete !== null) void removeSession(confirmDelete)
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Destructive-action approval prompt (delete/move batches). Dismissing
          the dialog without choosing is a denial — the safe default. */}
      <AlertDialog
        open={pendingApproval !== null}
        onOpenChange={(open) => {
          if (!open && pendingApproval !== null) void answerApproval('deny')
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Approve destructive action?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingApproval !== null ? (
                <>
                  <span className="font-medium text-foreground">
                    {pendingApproval.toolName}
                  </span>{' '}
                  wants to:{' '}
                  <span className="font-medium text-foreground">
                    {pendingApproval.reason}
                  </span>
                  <br />
                  This grants permission for this one call only. Dismissing
                  this prompt counts as a denial.
                </>
              ) : (
                ' '
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            {/* Plain buttons (not AlertDialogCancel/Action): those auto-close
                the dialog and would double-fire the decision through
                onOpenChange. State-driven close happens in answerApproval. */}
            <Button variant="outline" onClick={() => void answerApproval('deny')}>
              Deny
            </Button>
            <Button
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => void answerApproval('allow')}
            >
              Allow once
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function MessageBubble({
  message,
  streaming,
  running,
}: {
  message: ChatMessage
  streaming: boolean
  running: boolean
}) {
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground">
          {message.text}
        </div>
      </div>
    )
  }

  return (
    <div className="flex justify-start">
      <div className="w-full min-w-0 max-w-[95%] space-y-2">
        {message.tools.length > 0 && (
          <div className="space-y-1">
            {message.tools.map((t) => (
              <div key={t.callId} className="rounded-md border bg-muted/30 px-2 py-1 font-mono text-[11px]">
                <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                  <span className="shrink-0" aria-hidden>
                    →
                  </span>
                  <span className="shrink-0 font-semibold text-foreground">{t.name}</span>
                  <span className="truncate">{t.args}</span>
                </div>
                {t.status !== 'pending' ? (
                  <details className="mt-0.5">
                    <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground">
                      {t.status === 'ok' ? (
                        <Check className="h-3 w-3 shrink-0 text-emerald-500" aria-hidden />
                      ) : (
                        <X className="h-3 w-3 shrink-0 text-destructive" aria-hidden />
                      )}
                      <span className="truncate">{t.result.length > 120 ? `${t.result.slice(0, 120)}…` : t.result || 'done'}</span>
                    </summary>
                    {t.result !== '' && (
                      <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words text-[11px] text-muted-foreground">
                        {t.result}
                      </pre>
                    )}
                  </details>
                ) : (
                  <div className="mt-0.5 flex items-center gap-1.5 text-muted-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> running…
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {message.text !== '' && (
          <div className="whitespace-pre-wrap rounded-lg border bg-background px-3 py-2 text-sm">{message.text}</div>
        )}
        {message.text === '' && message.tools.length === 0 && streaming && message.error === null && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> thinking…
          </div>
        )}
        {message.error !== null && (
          <div className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
            {message.error}
          </div>
        )}
      </div>
    </div>
  )
}
