"use client"

import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  BarChart3,
  Bot,
  Inbox as InboxIcon,
  Mail,
  Settings as SettingsIcon,
} from 'lucide-react'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Toaster } from '@/components/ui/sonner'
import { ApiError, captureToken, getOverview, type Overview } from '@/lib/api'
import { cn } from '@/lib/utils'

const NAV_ITEMS = [
  { href: '/app/inbox', label: 'Inbox', icon: InboxIcon },
  { href: '/app/agent', label: 'Agent', icon: Bot },
  { href: '/app/analytics', label: 'Analytics', icon: BarChart3 },
  { href: '/app/settings', label: 'Settings', icon: SettingsIcon },
] as const

const POLL_INTERVAL_MS = 30_000

export default function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const [overview, setOverview] = useState<Overview | null>(null)
  const [overviewError, setOverviewError] = useState<string | null>(null)

  const isActive = (href: string) => pathname === href || pathname.startsWith(`${href}/`)

  // Persist a one-time ?token= into localStorage before any API call.
  useEffect(() => {
    captureToken()
  }, [])

  useEffect(() => {
    let active = true
    const load = async () => {
      try {
        const next = await getOverview()
        if (!active) return
        setOverview(next)
        setOverviewError(null)
      } catch (err) {
        if (!active) return
        setOverviewError(err instanceof ApiError ? err.message : 'Unknown error')
      }
    }
    void load()
    const timer = setInterval(() => void load(), POLL_INTERVAL_MS)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [])

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground md:flex-row">
      {/* Mobile top bar */}
      <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4 md:hidden">
        <Link href="/app/inbox" className="flex items-center gap-2 text-sm font-semibold">
          <span className="flex size-6 items-center justify-center rounded-md bg-gradient-to-br from-primary to-primary/70 text-primary-foreground">
            <Mail className="h-3.5 w-3.5" aria-hidden />
          </span>
          MailMinder
        </Link>
        <nav aria-label="Primary" className="ml-auto flex items-center gap-1">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              aria-label={label}
              aria-current={isActive(href) ? 'page' : undefined}
              className={cn(
                'rounded-md p-2 transition-colors',
                isActive(href) ? 'bg-accent text-accent-foreground' : 'text-muted-foreground',
              )}
            >
              <Icon className="h-4 w-4" aria-hidden />
            </Link>
          ))}
        </nav>
      </header>

      {/* Sidebar (md and up) */}
      <aside className="hidden w-60 shrink-0 flex-col border-r bg-muted/20 md:flex">
        <Link href="/app/inbox" className="flex h-14 items-center gap-2 border-b px-4">
          <span className="flex size-7 items-center justify-center rounded-lg bg-gradient-to-br from-primary to-primary/70 text-primary-foreground">
            <Mail className="h-4 w-4" aria-hidden />
          </span>
          <span className="text-base font-semibold tracking-tight">MailMinder</span>
        </Link>
        <nav aria-label="Primary" className="flex-1 space-y-0.5 p-3">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              aria-current={isActive(href) ? 'page' : undefined}
              className={cn(
                'flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors',
                isActive(href)
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
              )}
            >
              <Icon className="h-4 w-4" aria-hidden />
              {label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center justify-between border-t px-4 py-3">
          <Link
            href="/"
            className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            ← Site
          </Link>
        </div>
      </aside>

      {/* Main column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur">
          <div className="flex h-12 items-center gap-2 px-4 md:px-6">
            {overviewError !== null && overview === null ? (
              <Alert variant="destructive" className="h-auto min-w-0 flex-1">
                <AlertTitle>Cannot reach the MailMinder API server</AlertTitle>
                <AlertDescription>
                  Is it running?{' '}
                  <span className="break-words font-mono text-xs">{overviewError}</span>
                </AlertDescription>
              </Alert>
            ) : overview === null ? (
              <Skeleton className="h-5 w-64 max-w-full" />
            ) : (
              <OverviewLine overview={overview} />
            )}
            {overview !== null && overviewError !== null && (
              <Badge variant="destructive" className="ml-auto shrink-0">
                API offline
              </Badge>
            )}
          </div>
        </header>
        <main className="flex-1 px-4 py-4 md:px-6 md:py-5">{children}</main>
      </div>

      <Toaster richColors position="top-center" />
    </div>
  )
}

function OverviewLine({ overview }: { overview: Overview }) {
  const imapState = overview.imap.connected
    ? 'connected'
    : overview.imap.configured
      ? 'degraded'
      : 'off'
  return (
    <div className="flex min-w-0 items-center gap-2.5 text-sm">
      <span className="truncate font-medium" title={overview.mailbox}>
        {overview.mailbox}
      </span>
      <Separator orientation="vertical" className="hidden h-4 sm:block" />
      <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
        <span
          aria-hidden
          className={cn(
            'h-2 w-2 rounded-full',
            imapState === 'connected' && 'bg-emerald-500',
            imapState === 'degraded' && 'bg-amber-500',
            imapState === 'off' && 'bg-muted-foreground/40',
          )}
        />
        <span className="hidden sm:inline">
          {imapState === 'connected'
            ? 'IMAP connected'
            : imapState === 'degraded'
              ? 'IMAP not connected'
              : 'IMAP not configured'}
        </span>
        <span className="sm:hidden">
          {imapState === 'connected' ? 'connected' : imapState === 'degraded' ? 'offline' : 'off'}
        </span>
      </span>
      <Separator orientation="vertical" className="hidden h-4 md:block" />
      <span className="hidden truncate text-muted-foreground md:inline">
        LLM {overview.llm.provider}
        {overview.llm.model !== '' ? ` · ${overview.llm.model}` : ''}
      </span>
    </div>
  )
}
