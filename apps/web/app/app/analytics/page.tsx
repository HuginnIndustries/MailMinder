"use client"

import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Flag, HelpCircle, Inbox as InboxIcon, Mail } from 'lucide-react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from 'recharts'

import { ApiError, getStats } from '@/lib/api'
import type { MailStats } from '@mailminder/shared'
import { MAIL_CATEGORIES } from '@mailminder/shared'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

import { capitalize, shortDate } from '@/lib/format'

const CHART_COLORS = [
  'hsl(var(--chart-1))',
  'hsl(var(--chart-2))',
  'hsl(var(--chart-3))',
  'hsl(var(--chart-4))',
  'hsl(var(--chart-5))',
]
const colorFor = (i: number) => CHART_COLORS[i % CHART_COLORS.length]

const AXIS_TICK = { fontSize: 11, fill: 'hsl(var(--muted-foreground))' }

export default function AnalyticsPage() {
  const [stats, setStats] = useState<MailStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setStats(await getStats(30))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load stats')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  if (loading) {
    return (
      <div className="mx-auto max-w-6xl space-y-4">
        <Skeleton className="h-9 w-40" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
        <div className="grid gap-4 xl:grid-cols-2">
          <Skeleton className="h-72" />
          <Skeleton className="h-72" />
          <Skeleton className="h-72" />
          <Skeleton className="h-72" />
        </div>
      </div>
    )
  }

  if (error !== null || stats === null) {
    return (
      <div className="mx-auto max-w-6xl">
        <h1 className="mb-4 text-lg font-semibold tracking-tight">Analytics</h1>
        <Alert variant="destructive">
          <AlertTitle>Could not load analytics</AlertTitle>
          <AlertDescription>{error ?? 'Unknown error'}</AlertDescription>
        </Alert>
      </div>
    )
  }

  const daily = stats.daily.map((d) => ({ ...d, label: shortDate(d.date) }))
  const summaries = stats.summariesPerDay.map((d) => ({ ...d, label: shortDate(d.date) }))
  const folders = Object.entries(stats.byFolder).map(([folder, v]) => ({ folder, ...v }))
  const categories = MAIL_CATEGORIES.map((c) => ({ name: c, value: stats.byCategory?.[c] ?? 0 }))
  const senders = stats.topSenders

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <h1 className="text-lg font-semibold tracking-tight">Analytics</h1>

      {/* Stat cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard icon={<Mail className="h-4 w-4" />} label="Total messages" value={stats.total} />
        <StatCard icon={<InboxIcon className="h-4 w-4" />} label="Unread" value={stats.unread} />
        <StatCard icon={<Flag className="h-4 w-4" />} label="Flagged" value={stats.flagged} />
        <StatCard icon={<HelpCircle className="h-4 w-4" />} label="Uncategorized" value={stats.uncategorized} />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Messages per day — last 30 days</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={daily} margin={{ top: 4, right: 4, left: -16, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} tick={AXIS_TICK} minTickGap={24} />
                  <YAxis tickLine={false} axisLine={false} allowDecimals={false} tick={AXIS_TICK} />
                  <ChartTooltip cursor={{ fill: 'hsl(var(--muted) / 0.4)' }} />
                  <Bar dataKey="count" name="Messages" fill="hsl(var(--chart-1))" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">AI summaries saved per day</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={summaries} margin={{ top: 4, right: 4, left: -16, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} tick={AXIS_TICK} minTickGap={24} />
                  <YAxis tickLine={false} axisLine={false} allowDecimals={false} tick={AXIS_TICK} />
                  <ChartTooltip />
                  <Line
                    type="monotone"
                    dataKey="count"
                    name="Summaries"
                    stroke="hsl(var(--chart-2))"
                    strokeWidth={2}
                    dot={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Messages by category</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex flex-col items-center gap-3 sm:flex-row">
              <div className="h-56 w-full max-w-60 shrink-0">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={categories}
                      dataKey="value"
                      nameKey="name"
                      innerRadius={55}
                      outerRadius={85}
                      paddingAngle={2}
                      stroke="none"
                    >
                      {categories.map((c, i) => (
                        <Cell key={c.name} fill={colorFor(i)} />
                      ))}
                    </Pie>
                    <ChartTooltip />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <ul className="grid w-full grid-cols-1 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-2">
                {categories.map((c, i) => (
                  <li key={c.name} className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: colorFor(i) }} />
                    <span className="truncate text-muted-foreground">{capitalize(c.name)}</span>
                    <span className="ml-auto tabular-nums">{c.value}</span>
                  </li>
                ))}
              </ul>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Messages by folder</CardTitle>
            <CardDescription className="sr-only">Total and unread counts per folder</CardDescription>
          </CardHeader>
          <CardContent>
            {folders.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">No folders yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Folder</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead className="text-right">Unread</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {folders.map((f) => (
                    <TableRow key={f.folder}>
                      <TableCell className="max-w-0 truncate font-medium">{f.folder}</TableCell>
                      <TableCell className="text-right tabular-nums">{f.total}</TableCell>
                      <TableCell className="text-right tabular-nums">{f.unread}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium">Top senders</CardTitle>
        </CardHeader>
        <CardContent>
          {senders.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">No senders yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Sender</TableHead>
                  <TableHead className="w-24 text-right">Messages</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {senders.map((s) => (
                  <TableRow key={s.sender}>
                    <TableCell className="max-w-0 truncate font-medium">{s.sender}</TableCell>
                    <TableCell className="text-right tabular-nums">{s.count}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function StatCard({
  icon,
  label,
  value,
}: {
  icon: ReactNode
  label: string
  value: number
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardDescription>{label}</CardDescription>
        <span className="flex size-8 items-center justify-center rounded-full bg-primary/10 text-primary">
          {icon}
        </span>
      </CardHeader>
      <CardContent>
        <div className="text-3xl font-bold tabular-nums">{value}</div>
      </CardContent>
    </Card>
  )
}
