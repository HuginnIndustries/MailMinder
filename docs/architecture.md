# Architecture

MailMinder is a pnpm monorepo with five working packages and a vendored agent harness:

```
apps/web            Next.js 15 product app + landing page
packages/server     Hono API server: SQLite store, IMAP sync, agent runtime, SSE
packages/agent-core the mailSpine harness plugin: persona, tools, LLM adapter
packages/shared     API + data contracts (zod + TS types), shared by all four
packages/mcp-server MCP stdio server: a thin HTTP client over the server's REST API
packages/harness    vendored DeepSeek Harness (24 packages, MIT)
```

## Request flow

### Reading mail

```
web /app/inbox ─▶ GET /api/mailbox ─▶ Hono route ─▶ Store (SQLite, FTS5)
```

The **Store** (`packages/server/src/store.ts`) is the source of truth. It keeps `emails`
(deduped on `message_id`, with per-folder UID cursors in `sync_state`; rows are never
hard-deleted — delete is a soft delete into the local `Trash` folder), `summaries` (ride along
with their email), `settings` (runtime config, incl. IMAP + LLM), and an FTS5
index (`emails_fts`, external-content, with a LIKE fallback). All queries are prepared statements;
WAL mode + `foreign_keys=ON`.

### Syncing from IMAP

```
POST /api/sync ─▶ ImapSyncer.sync ─▶ per folder:
    mailboxOpen → UID cursor from sync_state
    first sync:  newest N (MAILMINDER_IMAP_INITIAL_SYNC_LIMIT, default 500)
    later syncs: UID last+1 : max
    fetch({uid, flags, envelope, source:true}) → simpleParser → upsertEmail
    → recordLocation(id, folder, uid)   [sync facts for mirror targeting]
    setSyncState(folder, maxUid) → mailboxClose
```

`imapflow` is configured from the settings table: `secure` for implicit TLS, `doSTARTTLS` for
starttls, `disableAutoIdle` (the server is event-driven, not idle-driven). Action mirroring
(`mirrorActions`) resolves each stored id → `{uid, folder}` (`store.targetsFor`) and applies
flag/move commands back to the mailbox **best-effort**, grouped per source folder: it
`mailboxOpen`s the folder first (UIDs are per-mailbox, and imapflow requires a selected mailbox
before message commands), runs that folder's ops, then closes it. Delete resolves the server's
real trash path via the `list()` special-use attribute (`\Trash`) instead of assuming a mailbox
named `Trash`. A mirror failure never fails the local operation; the next sync repairs flag
drift (stored flags are refreshed on re-delivery, and the store always wins on conflict).

**Server-side moves — mirror targets track them; the visible folder does not.** Sync cursors
only move forward, and a `message_id` conflict keeps the *first-synced* folder and UID (the L10
fix, which stops a message delivered to two synced folders from ping-ponging between them).
Since Phase 0 (WI2), sync additionally records every observed `(message, folder, uid)` in the
`message_locations` table, and `store.targetsFor` resolves mirror targets from the most recent
location (falling back to `emails.uid`/`emails.folder` for rows that predate the table). So if
you move a message in another mail client, the next sync of the destination folder refreshes
the mirror target and flag/move ops work again. What is still not tracked: the *visible*
folder column keeps the first-synced folder, so the message appears under its old folder in
the UI until that folder is re-synced from scratch (reset its cursor in `sync_state`); and
deleting the message elsewhere still leaves the local row.

### Talking to the agent

```
web /app/agent ─▶ POST /api/sessions/:id/messages (SSE)
                 ─▶ AgentRuntime.send
                     ├─ ensure harness session (ctx.agents.create, idempotent)
                     ├─ agent.followup(userMessage)
                     └─ await agent.whenIdle()
                 ◀─ session events bridged to SSE frames
```

The **AgentRuntime** (`packages/server/src/agent-runtime.ts`) boots once:

1. Sets `DSH_HOME` / `DSH_AGENTS_HOME` under the data dir.
2. `new Context()` + `ctx.plugin(mailSpine, { adapter: {routes}, mail, sessionLogDir })`.
3. Subscribes once to `session/event` and fans mapped events out to per-session listener sets.
4. Registers the **approval answerer** (see below) on the `approval/request` waterfall.

Event mapping (harness → SSE):

| SessionEvent | SSE event |
| --- | --- |
| `turn/start` | `start` |
| `assistant/chunk` (text-delta) | `text` |
| `assistant/message` | `message` (text blocks joined) |
| `tool/call` | `tool-call` `{callId, name, arguments}` |
| `tool/result` | `tool-result` `{callId, isError, text}` (text clipped to 4000 chars) |
| `approval/asked` | `approval-request` `{callId, toolName, reason}` |
| `turn/end` | `turn-end {reason: kind}` — plus `error` when `kind === 'error'` |

**Destructive-action approval gate (FU3).** The spine mounts the vendored
`@deepseek-ai/dsh-user-approval` service and registers a `tools/pre-execute`
gate: any `apply_email_actions` batch containing a `delete` or `move` action
returns `{kind: 'ask'}`, which the harness tool runtime resolves through the
approval seam. The flow: the service appends `approval/asked` (bridged to SSE
as `approval-request`), the runtime's answerer holds the tool call, and the
web chat shows an allow/deny dialog. `POST /api/sessions/:id/approval`
carries the decision back. Every outcome fails closed: no answerer composed,
no live SSE listener, an unknown session, or a client that went away mid-ask
settles the question as `unavailable`/`cancelled`/`rejected` and the call is
denied before it reaches the backend. The session log keeps the audited
`approval/asked`/`approval/decided` pair (log-only events, never in the model
transcript). Non-destructive actions (read, unread, archive, flag, unflag)
never ask.

SSE is a plain `ReadableStream` response (`text/event-stream`, `X-Accel-Buffering: no`); the
client parses frames with a fetch reader (EventSource can't POST or set headers). One session may
run one turn at a time — a second `POST` while running gets `409`.

### The spine

`mailSpine` (`packages/agent-core/src/spine.ts`) is a Cordis plugin built on the vendored harness.
It registers:

- a **persona** (MailMinder's voice + operating rules, `src/persona.ts`),
- **eight tools** (`src/tools.ts`) bound to a `MailBackend` — `mail_overview`, `list_emails`,
  `search_emails`, `get_mail_stats`, `read_email`, `set_email_category`, `save_email_summary`,
  `apply_email_actions` (delete is a soft delete into the local Trash folder),
- an **OpenAI-compatible LLM adapter** (`src/llm/`) — wire format, SSE decoding, request
  translation/serialization, and the provider plugin; routes come from server settings,
- **invariant checks** via the harness `InvariantRegistry` (enabled by default) — tool argument
  validation and consistency checks running around each step.

The server injects `MailBackend` (its own `Store`-backed implementation) at plugin mount, so the
agent's only view of the world is the tool surface.

### The MCP bridge (Phase 1)

```
MCP client (Claude Code / Desktop)
  ─▶ stdio ─▶ packages/mcp-server (McpServer + nine tools)
       ─▶ HTTPS fetch with X-MailMinder-Client: mcp ─▶ packages/server REST API
```

`packages/mcp-server` is deliberately the dumbest possible client: it translates MCP tool calls
into the same REST endpoints the web app uses (`/api/overview`, `/api/mailbox`, `/api/stats`,
`/api/sync`, plus the mutating category/action/summary posts) and renders compact text back.
It has no database driver, no IMAP client, and no server imports — one writer, one policy gate.
`MAILMINDER_MCP_READONLY=true` simply does not register the four mutating tools. Requests carry
the `X-MailMinder-Client: mcp` attribution header, and server errors (auth, IMAP-not-configured)
surface as tool errors carrying the server's own message. Summaries written by an MCP client go
through the same `POST /api/mailbox/summaries` route → `services.backend.saveSummaries` path the
built-in agent uses, with the same 4000-char / 5-highlights limits enforced at the HTTP boundary.

## Contracts

`packages/shared` defines the wire shapes (zod schemas + TS types): `MailListItem`, `MailEmail`,
`MailSummary`, `MailAction`/`MailActionResultEntry`, `MailStats`, the 8-value category taxonomy
(`MAIL_CATEGORIES`). Server, agent-core, and web all depend on it — a contract change is a change
in all three consumers at once (its test suite pins the schemas).

## Security posture

- Loopback by default; bearer-token auth on `/api/*` when `MAILMINDER_TOKEN` is set. The token
  is compared in constant time and accepted **only in the `Authorization` header** — query-string
  tokens are rejected (they leak into proxy/server logs).
- Email **HTML is never rendered** by the web app — only `bodyText`.
- Both stored secrets (IMAP password, LLM API key) are masked in `GET /api/settings`; saving
  `""` or the mask sentinel keeps the stored value.
- The agent has no tools beyond the eight mail operations; it cannot read the filesystem, run
  commands, or touch the DB directly.
- Destructive mail actions (`delete`, `move`) are gated behind a one-shot user approval prompt
  (the vendored `user-approval` seam): the tool call is held until the user explicitly allows it,
  and every failure mode — no channel, no listener, cancelled, rejected — fails closed to a
  denial. This is the standing defense against prompt-injected destructive actions (M1/FU3).
- The web app proxies `/api` same-origin (Next rewrite), so tokens never travel cross-origin.

## Failure domains

| Failure | Behavior |
| --- | --- |
| LLM down | turn ends with `reason: error`; SSE carries the error message; chat surfaces it; inbox still works |
| IMAP down | local store fully functional; sync endpoint returns 502 with the cause; actions mirror best-effort |
| settings change (`llm_*`) | agent runtime shuts down and re-boots in place |
| settings change (`imap_*`) | IMAP client disconnects/reconnects from the new settings |
| server restart | store is durable; sync cursors resume; harness session logs persist under `data/sessions` |

## What the landing page is

`apps/web/app/page.tsx` is the product/marketing site (features, benefits, FAQ) and the
de-facto product spec. It is a single client-rendered route; the product app under `/app` is
separate and talks to the API through `lib/api.ts`.
