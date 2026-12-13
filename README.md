# MailMinder

> AI-driven, self-hosted email management — open source, on hardware you control.
> Clean, categorize, and summarize your email with AI, while every byte of data stays on hardware you control.

[![CI](https://github.com/HuginnIndustries/MailMinder/actions/workflows/ci.yml/badge.svg)](https://github.com/HuginnIndustries/MailMinder/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](./LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-15.5-black.svg)](https://nextjs.org)
[![React](https://img.shields.io/badge/React-19-61dafb.svg)](https://react.dev)
[![Node](https://img.shields.io/badge/Node-22-3c873a.svg)](https://nodejs.org)
[![pnpm](https://img.shields.io/badge/pnpm-workspace-f69220.svg)](https://pnpm.io)

MailMinder is a **self-hosted** email management application. It connects to your mailbox over IMAP,
keeps a local SQLite store, and runs an **AI agent** on your own model — the built-in llama.cpp
helper by default (with one-click GGUF downloads from Hugging Face), or Ollama, LM Studio, or any
OpenAI-compatible endpoint — that can read your mail, categorize it, write summaries, and take
actions (archive, delete, flag, move). The landing page at `/` describes the product. MailMinder is
free and open source under the Apache-2.0 license.

Everything runs locally: no cloud dependency, no subscription, no data leaving your machine except
the prompts you send to your chosen model endpoint.

---

## Table of Contents

- [Architecture](#architecture)
- [Repository Layout](#repository-layout)
- [Prerequisites](#prerequisites)
- [Quick Start](#quick-start)
- [Configuration](#configuration)
- [The API](#the-api)
- [The Agent](#the-agent)
- [MCP server](#mcp-server)
- [Web Application](#web-application)
- [Vendored Agent Harness](#vendored-agent-harness)
- [Development](#development)
- [Data & Storage](#data--storage)
- [How It Was Built](#how-it-was-built)
- [License](#license)

---

## Architecture

```
┌────────────────────────┐      ┌─────────────────────────────────────────────┐
│  apps/web              │      │  packages/server (Hono, :8787)              │
│  Next.js 15 + React 19 │─────▶│  REST + SSE API, auth, settings             │
│  inbox · chat · stats  │      │  ┌──────────────┐   ┌───────────────────┐   │
└────────────────────────┘      │  │ Store        │   │ ImapSyncer        │   │
                                 │  │ (SQLite, FTS)│   │ (imapflow, mirror)│   │
                                 │  └──────┬───────┘   └────────┬──────────┘   │
                                 │         │                    │              │
                                 │         ▼                    ▼              │
                                 │  ┌───────────────────────────────────────┐  │
                                 │  │ MailBackend (read + act for agent/API)│  │
                                 │  └──────────────────┬────────────────────┘  │
                                 └─────────────────────┼───────────────────────┘
                                                       │
                                 ┌─────────────────────▼───────────────────────┐
                                 │  packages/agent-core                         │
                                 │  mailSpine: persona + 8 tools + LLM adapter │
                                 │  (vendored DeepSeek Harness spine)          │
                                 └─────────────────────┬───────────────────────┘
                                                       │ OpenAI-compatible HTTP
                                                       ▼
                                   llama.cpp (managed) / Ollama / any LLM
```

MCP clients reach the same API through a thin stdio bridge (Phase 1):

```
┌──────────────────────────────┐         ┌───────────────────────────┐
│  MCP clients                 │  stdio  │  packages/mcp-server      │
│  Claude Code · Claude Desktop│────────▶│  nine tools, thin MCP→REST│
└──────────────────────────────┘         └────────────┬──────────────┘
                                                      │ HTTP + X-MailMinder-Client: mcp
                                                      ▼
                                  ┌─────────────────────────────────────────────┐
                                  │  packages/server (Hono, :8787) — same API   │
                                  └─────────────────────────────────────────────┘
```

- **Store** (`packages/server/src/store.ts`) — SQLite (better-sqlite3, WAL mode) with FTS5
  full-text search. The local store is the source of truth; IMAP is a mirror.
- **ImapSyncer** (`packages/server/src/imap.ts`) — UID-cursor incremental sync per folder,
  best-effort action mirroring (read/flag/archive/delete/move) back to the mailbox.
- **MailBackend** (`packages/server/src/backend.ts`) — the read/act surface the agent tools
  call. The agent never touches the database or IMAP directly.
- **Agent runtime** (`packages/server/src/agent-runtime.ts`) — boots the vendored harness
  spine once, creates a harness session per chat session, and bridges session events to SSE.
- **Agent core** (`packages/agent-core`) — the `mailSpine` Cordis plugin: persona, tool
  definitions, the OpenAI-compatible LLM adapter, and invariant checks.
- **MCP server** (`packages/mcp-server`) — an MCP stdio server that is a thin HTTP client
  over the same REST API (see [MCP server](#mcp-server)). One writer, one policy gate: it
  opens no database and holds no state beyond env config.

## Repository Layout

```
apps/
  web/                    # Next.js app: landing page (/) + product app (/app/*)
packages/
  server/                 # Hono API server: store, IMAP, agent runtime, SSE
  agent-core/             # mailSpine: persona, tools, LLM adapter (harness plugin)
  shared/                 # API + data contracts (zod schemas, TS types)
  mcp-server/             # MCP stdio server: thin HTTP client over the REST API
  harness/                # vendored DeepSeek Harness (MIT) — 24 packages, see NOTICE.md
scripts/
  vendor-harness.mjs      # re-syncs packages/harness from the upstream checkout
docs/                     # architecture, development, contributing notes
use_for_agent_core/       # (gitignored, optional) local upstream harness checkout for re-syncing
```

## Prerequisites

- **Node.js ≥ 22.19** and **pnpm 9** (`corepack enable` works).
- An LLM. The easiest path is the **built-in llama.cpp helper**: install
  [llama.cpp](https://github.com/ggml-org/llama.cpp) so `llama-server` is on your PATH
  (`brew install llama.cpp` / `winget install llama.cpp`, or set `MAILMINDER_LLAMA_SERVER`
  to the binary), then download a GGUF model from Hugging Face and start it — all from the
  Settings page. Any OpenAI-compatible server works instead (Ollama, LM Studio, vLLM, a
  cloud API, …) — pick it in Settings or via environment (below).

## Quick Start

```sh
pnpm install

# Terminal 1 — API server on http://127.0.0.1:8787
pnpm --filter @mailminder/server dev

# Terminal 2 — web app on http://127.0.0.1:3000 (proxies /api to the server)
pnpm --filter @mailminder/web dev
```

Open <http://127.0.0.1:3000> — the landing page. The product app lives at
<http://127.0.0.1:3000/app> (inbox, AI agent chat, analytics, settings).

On first boot the server seeds a demo mailbox (18 messages across all 8 categories) so the UI
has something to show; configure your real IMAP account in **Settings** and hit **Sync now**.

### One command

```sh
pnpm dev        # runs both the server and the web app in parallel
pnpm test       # workspace test suites (vitest)
pnpm lint       # ESLint (web app)
pnpm typecheck  # workspace tsc --noEmit
pnpm build      # production builds (web: next build)
```

## Configuration

The server reads environment variables (all optional; sensible defaults shown):

| Variable | Default | Purpose |
| --- | --- | --- |
| `MAILMINDER_HOST` | `127.0.0.1` | API bind address |
| `MAILMINDER_PORT` | `8787` | API port |
| `MAILMINDER_DATA_DIR` | `./data` | Data directory (DB, session logs, harness homes) |
| `MAILMINDER_TOKEN` | *(unset)* | Bearer token required on `/api/*`; unset = open (loopback) |
| `MAILMINDER_LLM_PROVIDER` | `llamacpp` | Display label for the default route |
| `MAILMINDER_LLM_BASE_URL` | `http://127.0.0.1:8837/v1` | OpenAI-compatible base URL (follows `MAILMINDER_LLAMACPP_PORT`) |
| `MAILMINDER_LLM_MODEL` | `local` | Default model id (the managed llama-server answers as whatever it has loaded) |
| `MAILMINDER_LLM_API_KEY` | *(empty)* | API key for the default route |
| `MAILMINDER_LLM_CONTEXT_WINDOW` | *(unset)* | Declared context capacity in tokens for the route's models |
| `MAILMINDER_LLAMACPP_PORT` | `8837` | Loopback port for the managed llama.cpp server |
| `MAILMINDER_LLAMA_SERVER` | *(unset)* | Explicit `llama-server` binary path; PATH lookup when unset |
| `MAILMINDER_LLAMA_ARGS` | *(unset)* | Extra llama-server flags, whitespace-split (e.g. `-ngl 0` to force CPU) |
| `MAILMINDER_IMAP_INITIAL_SYNC_LIMIT` | `500` | Messages fetched per folder on first sync |

Runtime configuration (IMAP account, LLM route) lives in the **settings table** and is
edited via the Settings page or `PUT /api/settings`. Changing `llm_*` restarts the agent runtime;
changing `imap_*` reconnects the mailbox — both happen automatically on save.

Declare the LLM's context capacity (`llm_context_window` setting or
`MAILMINDER_LLM_CONTEXT_WINDOW`) when the endpoint does not advertise it — proxies like
LiteLLM don't — so long agent sessions budget against the real limit instead of a guessed
default. Leave it unset for endpoints whose discovery reports one.

If you set `MAILMINDER_TOKEN`, pass the token to the web app once via
`http://127.0.0.1:3000/app?token=…` — it is stored in `localStorage` and sent as a Bearer
header (the web proxy is same-origin, so no CORS is involved).

## The API

All endpoints are under `/api` (the web app proxies them same-origin). Auth: `Authorization:
Bearer <token>` in the request **header** when a token is configured. Query-string tokens
(`?token=`) are deliberately **not** accepted — they leak into proxy and server logs. The web app
captures a deep-linked `?token=` into `localStorage` on first load, then always sends the header.

| Method & path | Purpose |
| --- | --- |
| `GET /api/health` | Liveness |
| `GET /api/overview` | Mailbox line, IMAP/LLM status |
| `GET /api/mailbox?folder=&q=&unread=&category=&limit=&offset=` | One page + `total` for the filters (FTS on `q`) |
| `GET /api/mailbox/folders` | Known folders |
| `GET /api/mailbox/:id` | Full email + saved summary |
| `POST /api/mailbox/actions` | Batch actions `{actions:[{ids,action,folder?}]}` — mirrored to IMAP like agent actions |
| `POST /api/mailbox/categories` | Categorize `{ids, category}` |
| `GET /api/search?q=&limit=` | Full-text search |
| `GET /api/stats?days=30` | Dashboard stats |
| `GET /api/sessions` / `POST /api/sessions` / `DELETE /api/sessions/:id` | Agent chat sessions |
| `POST /api/sessions/:id/messages` | Run a turn — **SSE stream** of agent events (incl. `approval-request` prompts) |
| `POST /api/sessions/:id/approval` | Answer a pending destructive-action approval `{callId, decision: allow\|deny}` |
| `GET /api/settings` / `PUT /api/settings` | Runtime configuration (both secrets masked; `""`/mask on save = keep current) |
| `POST /api/sync` | Incremental IMAP sync now |
| `POST /api/demo/seed` | Seed the demo mailbox (no-op if any mail exists) |

The SSE stream emits `start`, `text` (deltas), `message`, `tool-call`, `tool-result`,
`turn-end`, and `error` events, terminated by `done`.

## The Agent

The agent is a **DeepSeek Harness** spine (`packages/agent-core/src/spine.ts`): a Cordis plugin
that wires a persona, eight mail tools, an OpenAI-compatible LLM adapter, and invariant checks.

| Tool | What it lets the agent do |
| --- | --- |
| `mail_overview` | Quick mailbox snapshot (counts, unread, recent activity) |
| `list_emails` | Browse the mailbox (folder / unread / category / query filters) |
| `search_emails` | Full-text search across subject/sender/body |
| `get_mail_stats` | Mailbox analytics (totals, per-folder/category counts, top senders) |
| `read_email` | Load one email (body, attachments, saved summary) |
| `set_email_category` | Categorize a batch of messages |
| `save_email_summary` | Persist AI summaries + highlights |
| `apply_email_actions` | Read/unread/flag/unflag/archive/delete/move batches |

`delete` is a **soft delete**: it moves the message to the local `Trash` folder (recoverable via
`move`), and mirrors a MOVE to the mailbox trash — never a hard removal.

**Destructive actions ask first.** A batch containing `delete` or `move` is held before it runs:
the chat shows an approval prompt (allow once / deny), backed by the vendored `user-approval`
service. A denial — or a missing/cancelled approval channel — refuses the whole call before any
message is touched; read/unread/flag/unflag/archive never ask.

Summaries are produced by asking the agent ("Summarize email `e_…`" — the message page does this
with a crafted prompt); results are persisted via `save_email_summary` and shown next to the message.

## MCP server

`packages/mcp-server` exposes MailMinder to MCP-capable agents (Claude Code, Claude Desktop, …)
over stdio. It is a **thin HTTP client over the same REST API** — it opens no database, imports no
server code, and holds no state beyond environment config. Every request it sends carries the
`X-MailMinder-Client: mcp` header, so the server can attribute MCP traffic.

Nine tools: `mail_overview`, `list_emails`, `search_emails`, `read_email`, `get_mail_stats`,
`set_email_category`, `save_email_summary`, `apply_email_actions`, `sync_mailbox`. There are
deliberately **no settings tools**: settings hold IMAP and LLM secrets, and the MCP surface should
never expose them.

| Variable                   | Default                  | Meaning                                                     |
| -------------------------- | ------------------------ | ----------------------------------------------------------- |
| `MAILMINDER_URL`           | `http://127.0.0.1:8787`  | Base URL of the running MailMinder server (trailing `/` stripped) |
| `MAILMINDER_TOKEN`         | unset                    | Bearer token; sent only when set, must match the server's `MAILMINDER_TOKEN` |
| `MAILMINDER_MCP_READONLY`  | unset                    | `true`/`1` starts the server without the four mutating tools (`set_email_category`, `save_email_summary`, `apply_email_actions`, `sync_mailbox` are absent entirely — not stubbed) |

**Claude Code** — start MailMinder, seed the demo mailbox, then register the server
(from the repository root, so the workspace filter resolves; `--silent` keeps pnpm's
lifecycle banner off stdout, which would corrupt the MCP stdio framing):

```bash
pnpm --filter @mailminder/server start &                       # MailMinder API on :8787
curl -X POST http://127.0.0.1:8787/api/demo/seed               # seed the demo mailbox
claude mcp add mailminder -- pnpm --silent --filter @mailminder/mcp-server start
```

Then in Claude Code: *"Give me my mail overview and list my last three unread messages."*

**Claude Desktop** — add the same server to `claude_desktop_config.json` (or point
`command` at `node` with the absolute path to `packages/mcp-server/bin/mailminder-mcp.mjs`):

```json
{
  "mcpServers": {
    "mailminder": {
      "command": "pnpm",
      "args": ["--silent", "--filter", "@mailminder/mcp-server", "start"],
      "env": { "MAILMINDER_URL": "http://127.0.0.1:8787", "MAILMINDER_MCP_READONLY": "true" }
    }
  }
}
```

`apply_email_actions` is the one destructive tool: `delete` moves messages to the local Trash
folder (recoverable); `move` changes folders. The client should confirm destructive batches with
the user.

## Web Application

`apps/web` hosts both the **landing page** (`/`, the product/marketing site) and the
**product app** (`/app`):

- **`/app/inbox`** — mailbox list: folder/unread/category filters, full-text search, per-row and
  bulk actions, categorization, message view with the AI summary panel and attachments.
- **`/app/agent`** — chat with the agent: streaming responses, visible tool activity, session
  management, quick-start suggestions.
- **`/app/analytics`** — dashboard: totals, daily volume, summaries per day, per-folder and
  per-category breakdowns, top senders.
- **`/app/settings`** — IMAP account + sync, LLM route, demo seed.

## Vendored Agent Harness

`packages/harness/**` contains 24 packages vendored from the MIT-licensed
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`0.1.2-alpha.1`). A local
upstream checkout at `use_for_agent_core/` (gitignored, not part of this repository; **never edit
it**) is only needed to re-sync. Upstream is consumed from source
(via `tsx` in dev, tsdown-built in production). `scripts/vendor-harness.mjs` re-syncs the vendor
tree — see `packages/harness/NOTICE.md` for the package map, the peer-dependency filtering, and
the recorded local patches. The app packages declare the vendored packages they import directly as
`workspace:*` dependencies (pnpm strict node_modules).

## Development

```sh
pnpm install
pnpm lint           # ESLint (apps/web, eslint.config.mjs)
pnpm typecheck      # per-package tsc --noEmit (vendored tree excluded from -b)
pnpm test           # vitest: shared contracts, agent-core spine, server store
pnpm build
```

Per-package commands also work: `pnpm --filter @mailminder/server dev`, etc.

CI (`.github/workflows/ci.yml`) runs the same `gates` job (`pnpm lint` +
`pnpm typecheck` + `pnpm test`) plus a `build` job on every PR and push to `main`;
both must be green before a PR merges (Phase 0.5).

Notes:

- The vendored harness sources join the app TypeScript programs, so the app `tsconfig.json`
  files relax the same eight strictness flags the harness itself uses. `packages/shared` stays
  fully strict — it contains no vendored code.
- `better-sqlite3` is a native module; `pnpm install` compiles it for your platform.

## Data & Storage

Everything lives under the data directory (`MAILMINDER_DATA_DIR`, default `./data` — gitignored):

| Path | Contents |
| --- | --- |
| `mailminder.db` | SQLite store (WAL): emails, message_locations, summaries, settings, sync cursors, FTS index |
| `sessions/` | Harness session logs (JSONL) |
| `dsh-home/`, `dsh-agents/` | Harness runtime homes (`DSH_HOME` / `DSH_AGENTS_HOME`) |

## How It Was Built

MailMinder was designed, specified, and reviewed by James Sesler, who also owns its testing and
releases. AI coding agents wrote much of the implementation, working from the written phase specs
in [`roadmap/`](roadmap/). Under [`roadmap/REVIEW-PROTOCOL.md`](roadmap/REVIEW-PROTOCOL.md), a separate
review agent audits each phase against its spec and verifies claims by reading the code and running
the commands, and CI (lint, typecheck, tests, build) must pass before merge.

## License

Apache-2.0 — see [LICENSE](./LICENSE). The vendored agent harness is MIT-licensed; its notice and
the upstream license texts are in `packages/harness/` (`NOTICE.md`, `LICENSE-DeepSeek`,
`LICENSE-cordis`).
