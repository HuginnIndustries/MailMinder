"use client"

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  Archive,
  Check,
  Flag,
  FolderInput,
  Inbox as InboxIcon,
  Loader2,
  MoreHorizontal,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'

import {
  ApiError,
  applyMailActions,
  listFolders,
  listMailbox,
  setMailCategories,
} from '@/lib/api'
import type { MailActionKind, MailActionResultEntry, MailCategory, MailListItem } from '@mailminder/shared'
import { MAIL_CATEGORIES } from '@mailminder/shared'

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
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

import { CATEGORY_BADGE_CLASS, capitalize, timeAgo } from '@/lib/format'
import { cn } from '@/lib/utils'

const PAGE_SIZE = 100
const SEARCH_DEBOUNCE_MS = 300

export default function InboxPage() {
  const router = useRouter()

  const [items, setItems] = useState<MailListItem[]>([])
  const [total, setTotal] = useState(0)
  const [folders, setFolders] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Sequence guard: ignore responses from requests that were superseded by a
  // newer filter change (mirrors the layout's polling pattern).
  const reqSeq = useRef(0)

  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [folder, setFolder] = useState('all')
  const [category, setCategory] = useState('all')
  const [unreadOnly, setUnreadOnly] = useState(false)

  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [pendingDelete, setPendingDelete] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)

  // Debounce the search box by 300 ms.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [searchInput])

  useEffect(() => {
    listFolders()
      .then((res) => setFolders(res.folders))
      .catch(() => setFolders([]))
  }, [])

  // Reset to page 1 whenever any filter changes.
  const load = useCallback(async () => {
    const seq = ++reqSeq.current
    setLoading(true)
    setError(null)
    try {
      const res = await listMailbox({
        folder: folder === 'all' ? undefined : folder,
        query: search === '' ? undefined : search,
        unreadOnly,
        category: category === 'all' ? undefined : (category as MailCategory),
        limit: PAGE_SIZE,
        offset: 0,
      })
      if (seq !== reqSeq.current) return
      setItems(res.items)
      setTotal(res.total)
    } catch (err) {
      if (seq !== reqSeq.current) return
      setError(err instanceof ApiError ? err.message : 'Failed to load the mailbox')
    } finally {
      if (seq === reqSeq.current) setLoading(false)
    }
  }, [search, folder, category, unreadOnly])

  const loadMore = useCallback(async () => {
    if (loading || loadingMore) return
    const seq = ++reqSeq.current
    setLoadingMore(true)
    try {
      const res = await listMailbox({
        folder: folder === 'all' ? undefined : folder,
        query: search === '' ? undefined : search,
        unreadOnly,
        category: category === 'all' ? undefined : (category as MailCategory),
        limit: PAGE_SIZE,
        offset: items.length,
      })
      if (seq !== reqSeq.current) return
      setItems((prev) => [...prev, ...res.items])
      setTotal(res.total)
    } catch (err) {
      if (seq !== reqSeq.current) return
      toast.error(err instanceof ApiError ? err.message : 'Failed to load more messages')
    } finally {
      if (seq === reqSeq.current) setLoadingMore(false)
    }
  }, [search, folder, category, unreadOnly, items.length, loading, loadingMore])

  useEffect(() => {
    void load()
  }, [load])

  // Prune the bulk selection to messages that are still visible.
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev
      const visible = new Set(items.map((i) => i.id))
      let changed = false
      const next = new Set<string>()
      for (const id of prev) {
        if (visible.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [items])

  const reportResults = (results: MailActionResultEntry[], verb: string) => {
    const failed = results.filter((r) => !r.applied)
    if (failed.length === 0) {
      toast.success(`${results.length} message${results.length === 1 ? '' : 's'} ${verb}`)
    } else {
      const detail = failed[0]?.error !== undefined ? ` — ${failed[0].error}` : ''
      toast.error(
        `${verb} failed for ${failed.length} of ${results.length}: ` +
          failed.map((f) => f.id).join(', ') +
          detail,
      )
    }
  }

  const runAction = useCallback(
    async (ids: string[], action: MailActionKind, moveFolder?: string) => {
      if (ids.length === 0) return
      setBusy(true)
      try {
        const res = await applyMailActions([
          { ids, action, ...(moveFolder !== undefined ? { folder: moveFolder } : {}) },
        ])
        const verb =
          action === 'read'
            ? 'marked read'
            : action === 'unread'
              ? 'marked unread'
              : action === 'flag'
                ? 'flagged'
                : action === 'unflag'
                  ? 'unflagged'
                  : action === 'archive'
                    ? 'archived'
                    : action === 'delete'
                      ? 'moved to trash'
                      : `moved to ${moveFolder ?? 'folder'}`
        reportResults(res.results, verb)
        if (action === 'archive' || action === 'delete' || action === 'move') {
          setSelected((prev) => {
            const next = new Set(prev)
            for (const id of ids) next.delete(id)
            return next
          })
        }
        await load()
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : 'Action failed')
      } finally {
        setBusy(false)
      }
    },
    [load],
  )

  const runCategorize = useCallback(
    async (ids: string[], cat: MailCategory) => {
      if (ids.length === 0) return
      setBusy(true)
      try {
        const res = await setMailCategories(ids, cat)
        toast.success(`Categorized ${res.updated} message${res.updated === 1 ? '' : 's'} as ${cat}`)
        await load()
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : 'Failed to categorize')
      } finally {
        setBusy(false)
      }
    },
    [load],
  )

  const allSelected = items.length > 0 && items.every((i) => selected.has(i.id))
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(items.map((i) => i.id)))
  const toggleOne = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-lg font-semibold tracking-tight">Inbox</h1>
        {!loading && error === null && (
          <span className="text-sm text-muted-foreground">
            {items.length} of {total} message{total === 1 ? '' : 's'}
          </span>
        )}
        {busy && <span className="text-xs text-muted-foreground">Updating…</span>}
      </div>

      {/* Toolbar */}
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden
            className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search mail…"
            aria-label="Search mail"
            className="pl-8"
          />
        </div>
        <Select value={folder} onValueChange={setFolder}>
          <SelectTrigger className="w-full sm:w-40">
            <SelectValue placeholder="Folder" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All folders</SelectItem>
            {folders.map((f) => (
              <SelectItem key={f} value={f}>
                {f}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={category} onValueChange={setCategory}>
          <SelectTrigger className="w-full sm:w-40">
            <SelectValue placeholder="Category" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All categories</SelectItem>
            {MAIL_CATEGORIES.map((c) => (
              <SelectItem key={c} value={c}>
                {capitalize(c)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <label className="flex shrink-0 cursor-pointer select-none items-center gap-2 text-sm text-muted-foreground">
          <Switch checked={unreadOnly} onCheckedChange={setUnreadOnly} aria-label="Unread only" />
          Unread only
        </label>
      </div>

      {/* Bulk actions */}
      {selected.size > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2">
          <span className="text-sm font-medium">{selected.size} selected</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void runAction([...selected], 'read')}>
            Mark read
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void runAction([...selected], 'unread')}>
            Mark unread
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void runAction([...selected], 'archive')}>
            <Archive className="h-3.5 w-3.5" aria-hidden /> Archive
          </Button>
          <Select
            value="pick"
            onValueChange={(v) => {
              if (v === 'pick') return
              void runCategorize([...selected], v as MailCategory)
            }}
          >
            <SelectTrigger className="h-8 w-auto gap-1.5 text-xs" aria-label="Categorize selected">
              <Check className="h-3.5 w-3.5" aria-hidden /> Categorize
            </SelectTrigger>
            <SelectContent align="start">
              {MAIL_CATEGORIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {capitalize(c)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() => setPendingDelete([...selected])}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden /> Move to Trash
          </Button>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </div>
      )}

      {error !== null && !loading ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load the mailbox</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : (
        <div className="rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-10">
                  <Checkbox checked={allSelected} onCheckedChange={toggleAll} aria-label="Select all" />
                </TableHead>
                <TableHead>Subject</TableHead>
                <TableHead className="hidden md:table-cell">Sender</TableHead>
                <TableHead className="hidden lg:table-cell">Preview</TableHead>
                <TableHead className="hidden sm:table-cell">Folder</TableHead>
                <TableHead className="hidden xl:table-cell">Category</TableHead>
                <TableHead className="text-right">Received</TableHead>
                <TableHead className="w-10" aria-label="Row actions" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                Array.from({ length: 6 }, (_, i) => (
                  <TableRow key={i} className="hover:bg-transparent">
                    <TableCell>
                      <Skeleton className="h-4 w-4" />
                    </TableCell>
                    <TableCell>
                      <Skeleton className="h-4 w-40" />
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <Skeleton className="h-4 w-28" />
                    </TableCell>
                    <TableCell className="hidden lg:table-cell">
                      <Skeleton className="h-4 w-52" />
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <Skeleton className="h-5 w-16 rounded-full" />
                    </TableCell>
                    <TableCell className="hidden xl:table-cell">
                      <Skeleton className="h-5 w-20 rounded-full" />
                    </TableCell>
                    <TableCell>
                      <Skeleton className="ml-auto h-4 w-16" />
                    </TableCell>
                    <TableCell />
                  </TableRow>
                ))
              ) : items.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={8} className="py-16">
                    <div className="flex flex-col items-center gap-2 text-center">
                      <span className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
                        <InboxIcon className="h-6 w-6" aria-hidden />
                      </span>
                      <p className="text-sm font-medium">No messages match</p>
                      <p className="max-w-xs text-sm text-muted-foreground">
                        Try a different folder, or clear the search and filters.
                      </p>
                    </div>
                  </TableCell>
                </TableRow>
              ) : (
                items.map((item) => (
                  <MailRow
                    key={item.id}
                    item={item}
                    folders={folders}
                    busy={busy}
                    checked={selected.has(item.id)}
                    onToggle={() => toggleOne(item.id)}
                    onOpen={() => router.push(`/app/inbox/${item.id}`)}
                    onAction={runAction}
                    onCategorize={runCategorize}
                    onDelete={(ids) => setPendingDelete(ids)}
                  />
                ))
              )}
            </TableBody>
          </Table>
        </div>
      )}

      {!loading && error === null && items.length < total && (
        <div className="mt-3 flex justify-center">
          <Button variant="outline" size="sm" disabled={loadingMore} onClick={() => void loadMore()}>
            {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
            Load more
          </Button>
        </div>
      )}

      <AlertDialog open={pendingDelete !== null} onOpenChange={(open) => !open && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Move {pendingDelete?.length ?? 0} message{(pendingDelete?.length ?? 0) === 1 ? '' : 's'} to Trash?
            </AlertDialogTitle>
            <AlertDialogDescription>
              They will be moved to the local Trash folder, where they can be restored.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={async () => {
                const ids = pendingDelete
                setPendingDelete(null)
                if (ids !== null) await runAction(ids, 'delete')
              }}
            >
              Move to Trash
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function MailRow({
  item,
  folders,
  busy,
  checked,
  onToggle,
  onOpen,
  onAction,
  onCategorize,
  onDelete,
}: {
  item: MailListItem
  folders: string[]
  busy: boolean
  checked: boolean
  onToggle: () => void
  onOpen: () => void
  onAction: (ids: string[], action: MailActionKind, folder?: string) => void
  onCategorize: (ids: string[], category: MailCategory) => void
  onDelete: (ids: string[]) => void
}) {
  return (
    <TableRow onClick={onOpen} className={cn('cursor-pointer transition-colors', !item.unread && 'opacity-70')}>
      <TableCell className="w-10" onClick={(e) => e.stopPropagation()}>
        <Checkbox checked={checked} onCheckedChange={onToggle} aria-label={`Select ${item.subject || 'this message'}`} />
      </TableCell>
      <TableCell className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-label={item.unread ? 'Unread' : 'Read'}
            className={cn('h-2 w-2 shrink-0 rounded-full', item.unread ? 'bg-primary' : 'bg-transparent')}
          />
          <Link
            href={`/app/inbox/${item.id}`}
            onClick={(e) => e.stopPropagation()}
            className={cn(
              'min-w-0 flex-1 truncate text-sm font-medium hover:underline',
              item.unread ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            {item.subject !== '' ? item.subject : '(no subject)'}
          </Link>
          {item.flagged && <Flag className="h-3 w-3 shrink-0 fill-current text-amber-500" aria-label="Flagged" />}
          {item.summarized && <Sparkles className="h-3 w-3 shrink-0 text-muted-foreground" aria-label="Summarized" />}
        </div>
      </TableCell>
      <TableCell className="hidden max-w-0 truncate text-sm text-muted-foreground md:table-cell">
        {item.senderName ?? item.sender}
      </TableCell>
      <TableCell className="hidden max-w-0 truncate text-sm text-muted-foreground lg:table-cell">
        {item.snippet}
      </TableCell>
      <TableCell className="hidden sm:table-cell">
        <Badge variant="secondary" className="max-w-32 truncate font-normal">
          {item.folder}
        </Badge>
      </TableCell>
      <TableCell className="hidden xl:table-cell">
        {item.category !== null ? (
          <Badge variant="outline" className={cn('font-normal', CATEGORY_BADGE_CLASS[item.category])}>
            {item.category}
          </Badge>
        ) : (
          <span className="text-xs text-muted-foreground/60">—</span>
        )}
      </TableCell>
      <TableCell className="whitespace-nowrap text-right text-xs text-muted-foreground" title={timeAgo(item.receivedAt)}>
        {timeAgo(item.receivedAt)}
      </TableCell>
      <TableCell onClick={(e) => e.stopPropagation()}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-muted-foreground"
              aria-label={`Actions for ${item.subject || 'this message'}`}
              disabled={busy}
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem onClick={() => onAction([item.id], item.unread ? 'read' : 'unread')}>
              {item.unread ? 'Mark as read' : 'Mark as unread'}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onAction([item.id], item.flagged ? 'unflag' : 'flag')}>
              <Flag className={cn('h-4 w-4', item.flagged && 'fill-current text-amber-500')} aria-hidden />
              {item.flagged ? 'Unflag' : 'Flag'}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onAction([item.id], 'archive')}>
              <Archive className="h-4 w-4" aria-hidden /> Archive
            </DropdownMenuItem>
            <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => onDelete([item.id])}>
              <Trash2 className="h-4 w-4" aria-hidden /> Move to Trash
            </DropdownMenuItem>
            {folders.length > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <FolderInput className="h-4 w-4" aria-hidden /> Move to…
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="max-h-64 overflow-y-auto">
                    {folders.filter((f) => f !== item.folder).map((f) => (
                      <DropdownMenuItem key={f} onClick={() => onAction([item.id], 'move', f)}>
                        {f}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Sparkles className="h-4 w-4" aria-hidden /> Categorize
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-72 overflow-y-auto">
                {MAIL_CATEGORIES.map((c) => (
                  <DropdownMenuItem key={c} onClick={() => onCategorize([item.id], c)}>
                    <span className={cn('capitalize', item.category === c && 'font-semibold')}>{c}</span>
                    {item.category === c && <Check className="ml-auto h-4 w-4" aria-hidden />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  )
}
