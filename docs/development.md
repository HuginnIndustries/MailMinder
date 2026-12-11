# Development

Everything you need to run, edit, and troubleshoot MailMinder locally.

## Prerequisites

| Tool | Minimum | Notes |
| --- | --- | --- |
| Node.js | 22.19+ | `Promise.withResolvers` (ES2024) and native better-sqlite3 builds |
| pnpm | 9 | repo ships `pnpm-lock.yaml` and `packageManager: pnpm@9.15.9` (`corepack enable`) |
| Git | any | |
| llama.cpp `llama-server` (or Ollama / any OpenAI-compatible server) | — | for a working agent; not needed for inbox/search/stats |

## First run

```sh
pnpm install

pnpm --filter @mailminder/server dev   # API on http://127.0.0.1:8787
pnpm --filter @mailminder/web dev      # web on http://127.0.0.1:3000

# or everything in parallel:
pnpm dev
```

The server seeds a 18-message demo mailbox on first boot (no-op if mail already exists —
`POST /api/demo/seed` re-runs it). Point the Settings page at your IMAP account and hit
**Sync now**.

## Scripts

Root (fan out with `pnpm -r`):

| Script | What it does |
| --- | --- |
| `pnpm dev` | server (`tsx watch`) + web (`next dev`) in parallel |
| `pnpm build` | `next build` (web); other packages have no build step (source + tsx) |
| `pnpm start` | production run |
| `pnpm test` | vitest suites: shared (contract schemas), agent-core (wire + spine E2E vs mock OpenAI server), server (store) |
| `pnpm lint` | ESLint on `apps/web` (`eslint.config.mjs`, Next.js core-web-vitals + TypeScript rules) |
| `pnpm typecheck` | per-package `tsc --noEmit` |

Per-package: `pnpm --filter @mailminder/server <script>` etc.

## Configuration

| Env | Default | Purpose |
| --- | --- | --- |
| `MAILMINDER_HOST` / `MAILMINDER_PORT` | `127.0.0.1` / `8787` | API bind |
| `MAILMINDER_DATA_DIR` | `./data` | DB + session logs + harness homes |
| `MAILMINDER_TOKEN` | unset | bearer token for `/api/*` |
| `MAILMINDER_LLM_*` | built-in llama.cpp defaults (`llamacpp` @ `http://127.0.0.1:8837/v1`) | initial LLM route (overridden by settings table after first save) |
| `MAILMINDER_LLAMACPP_PORT` / `MAILMINDER_LLAMA_SERVER` | `8837` / PATH lookup | managed llama-server port and binary override |
| `MAILMINDER_LLAMA_ARGS` | *(unset)* | extra llama-server flags, whitespace-split (e.g. `-ngl 0` to force CPU) |
| `MAILMINDER_IMAP_INITIAL_SYNC_LIMIT` | `500` | first-sync fetch cap per folder |
| `MAILMINDER_API_URL` (web) | `http://127.0.0.1:8787` | the `/api` rewrite target |

Runtime config (IMAP, LLM) is edited in the **Settings** page or via `PUT /api/settings`;
`llm_*` changes restart the agent runtime, `imap_*` changes reconnect the mailbox, automatically.

## TypeScript strategy

The vendored harness sources join the app `tsc` programs, so the app-level tsconfigs
(`packages/agent-core`, `packages/server`) relax the same eight flags the harness vendor tsconfig
relaxes (`noImplicitAny`, `noImplicitThis`, `strictFunctionTypes`,
`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`,
`noUnusedLocals`, `noUnusedParameters`) while keeping the rest of `strict`. `packages/shared`
has no vendored code and stays fully strict. **Never** run `tsc -b` across the vendored tree.

## Working with the vendored harness

- `use_for_agent_core/` is an optional, gitignored local upstream checkout used only for re-syncing —
  **read-only, never edit**. Obtain it from https://github.com/deepseek-ai/deepseek-harness.
- `packages/harness/` is the vendored copy (24 packages, MIT, see
  `packages/harness/NOTICE.md`). To re-sync after an upstream update:
  ```sh
  node scripts/vendor-harness.mjs --force
  pnpm install
  ```
  The script re-applies the recorded local patches (see `LOCAL_PATCHES` in the script and the
  "Local patches" section of NOTICE.md) and rewrites manifests (private, no `bin`,
  filtered peer deps, `lib` → `src`).
- App packages must declare every vendored package they import **directly** as a `workspace:*`
  dependency — pnpm's strict `node_modules` will not let you rely on transitive visibility.

## Debugging notes

- **SSE**: `curl -N -X POST http://127.0.0.1:8787/api/sessions/<id>/messages -d '{"text":"…"}'`
  prints the raw event stream (`event:`/`data:` frames, terminated by `done`).
- **Agent without a real model**: `packages/agent-core/tests/spine.spec.ts` runs the full spine
  against a mock OpenAI-compatible SSE server — a fast way to exercise the loop in isolation.
- **IMAP**: the syncer logs per-folder progress; `GET /api/overview` shows
  `imap.configured` / `imap.connected`.
- **SQLite**: `sqlite3 data/mailminder.db` — tables `emails`, `summaries`, `settings`,
  `sync_state`, `emails_fts`.
- **Session logs**: JSONL under `data/sessions/` (harness-persisted turns).
- **Auth**: with `MAILMINDER_TOKEN` set, the API accepts the `Authorization: Bearer …` header
  only — query-string tokens are deliberately rejected (they leak into proxy/server logs). The
  web client accepts a one-time `?token=` deep link, stores it in `localStorage`, and always
  sends the header.

## Known caveats

- The web app never renders `bodyHtml` (XSS surface) — summaries and plain text only.
- IMAP action mirroring is best-effort by design; the local store wins and the next sync repairs
  drift.
- `next build` runs with `eslint.ignoreDuringBuilds: true`; `pnpm lint` and `pnpm typecheck`
  (both in CI) are the real gates.
- `PUT /api/settings` restarts the agent runtime whenever any `llm_*` key is in the patch —
  including a context-window-only edit. Live agent sessions are disposed and any in-flight turn
  dies (JSONL logs survive). The declared context window is baked into the LLM route at boot, so
  the restart is what applies it (R6: revisit if live sessions become precious).
- Never run `next build` in a checkout while its `next dev` server is running: the build rewrites
  `.next` under the dev server and every static asset 404s until the dev server restarts.
