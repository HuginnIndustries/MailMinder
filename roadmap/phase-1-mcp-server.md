# Phase 1 — MCP server: MailMinder as the local mail backend for any agent

Expose MailMinder's mail tools over the Model Context Protocol so MCP clients
(Claude Code, Claude Desktop, other agent runtimes) can list, search, read, categorize,
summarize, and act on the user's mailbox — locally, through the exact same guarded
surface the built-in agent uses.

Read the **Global guardrails** in `ROADMAP.md`. Requires Phase 0 merged.
Branch: `phase-1-mcp-server`.

## Architecture decision (do not deviate)

The MCP server is a **thin client over the existing HTTP API** — a new package
`packages/mcp-server` that talks to `http://127.0.0.1:8787/api/*` with the bearer token.

It must **not** open the SQLite database or import `@mailminder/server`. Reasons: the
server process owns the IMAP connection (mirroring must keep working), owns approval
policy, and better-sqlite3 multi-process access is a footgun. One writer, one policy
gate. The MCP process holds no state beyond its config.

```
MCP client (Claude Code / Desktop)
   │ stdio (JSON-RPC)
   ▼
packages/mcp-server  ──HTTP──▶  packages/server /api/*  ──▶ Store / IMAP / approvals
```

## Work items

### 1. Package scaffold

`packages/mcp-server/` — name `@mailminder/mcp-server`, bin `mailminder-mcp`.
Dependencies: `@modelcontextprotocol/sdk` (latest), `zod`, `@mailminder/shared`
(workspace). Dev: `vitest`, `tsx`. Mirror the tsconfig pattern of `packages/shared`
(fully strict — this package contains no vendored code).

Entry point `src/index.ts`: build an `McpServer` (from
`@modelcontextprotocol/sdk/server/mcp.js`) and connect a `StdioServerTransport`
(`@modelcontextprotocol/sdk/server/stdio.js`). Read the SDK's README/types from
`node_modules` after install and follow the current API — do not code from memory.

Config from env only (MCP clients pass env in their config):

| Var | Default | Purpose |
| --- | --- | --- |
| `MAILMINDER_URL` | `http://127.0.0.1:8787` | API base |
| `MAILMINDER_TOKEN` | *(empty)* | Bearer token, sent when set |
| `MAILMINDER_MCP_READONLY` | `false` | When true, do not register mutating tools at all |

### 2. HTTP client

`src/client.ts`: small typed fetch wrapper — `Authorization: Bearer` header when token
set, JSON errors surfaced as `Error` with the server's message, 15 s timeout via
`AbortSignal.timeout`. No retries (the MCP client owns retry UX). Reuse types from
`@mailminder/shared`; add local types only for wire shapes shared doesn't cover
(`{ items, total }`, sync result).

### 3. Tools

Register with zod input schemas and **text content** results (compact, model-friendly —
reuse the formatting philosophy of `packages/agent-core/src/tools.ts`, e.g. one line per
message row). Read-only tools are annotated `readOnlyHint: true`; mutating tools
`destructiveHint` where the SDK supports annotations.

| MCP tool | Method | Notes |
| --- | --- | --- |
| `mail_overview` | GET `/api/overview` | mailbox line + imap/llm status |
| `list_emails` | GET `/api/mailbox` | folder, query, unreadOnly, category, limit ≤100, offset; report `total` in the text |
| `search_emails` | GET `/api/mailbox?q=` | thin alias with query+limit only |
| `read_email` | GET `/api/mailbox/:id` | headers, bodyText clipped to 8000 chars, attachment names, saved summary if present |
| `get_mail_stats` | GET `/api/stats` | days param, render like agent-core's `statsText` |
| `set_email_category` | POST `/api/mailbox/categories` | ids + category enum from `MAIL_CATEGORIES` |
| `save_email_summary` | *(new route — see item 4)* | persist summaries written by the calling model |
| `apply_email_actions` | POST `/api/mailbox/actions` | batched; omitted entirely in READONLY mode |
| `sync_mailbox` | POST `/api/sync` | returns per-folder fetched/stored/failures |

Do **not** expose settings read/write over MCP. Ever. Settings hold secrets and the MCP
surface is reachable by any model the user wires up.

### 4. New server route for summaries

The HTTP API currently has no summary-write endpoint (only the built-in agent tool).
Add to `packages/server/src/app.ts`:

```
POST /api/mailbox/summaries   { entries: [{ id, summary, highlights? }] }  → { saved }
```

zod-validated (summary ≤ 4000 chars, highlights ≤ 5 × 500 chars), routed through
`services.backend.saveSummaries`. Server test required.

### 5. Destructive-action policy

`apply_email_actions` over MCP calls the HTTP route, which applies actions directly —
the Phase 0 approval flow lives in the *agent* path, not the HTTP path. MCP clients have
their own human-confirmation UX for tool calls, so the policy is:

- Tool description must state plainly: *"delete moves messages to the local Trash folder
  (recoverable); move changes folders. The client should confirm destructive batches
  with the user."*
- `MAILMINDER_MCP_READONLY=true` must remove `apply_email_actions`,
  `set_email_category`, `save_email_summary`, and `sync_mailbox` from registration —
  not stub them to errors. A tool that exists but always fails is worse than absent.

### 6. Docs & DX

- README: new "MCP server" section with a Claude Code (`claude mcp add`) and Claude
  Desktop (`claude_desktop_config.json`) example, both using
  `pnpm --filter @mailminder/mcp-server start` or the built bin, env table, and the
  read-only mode.
- `docs/architecture.md`: add the MCP box to the diagram (thin HTTP client, one writer).
- Root `pnpm dev` unchanged (MCP server is started by MCP clients, not by us).

## Testing requirements

- Unit: each tool handler against a mocked `fetch` (happy path + server error surfaced
  with the server's message + zod rejection of bad input).
- Read-only mode: registered tool list contains no mutating tools.
- Integration (vitest): boot the real Hono app in-process via `createApp` with a temp
  Store (pattern exists in `packages/server/tests/app.spec.ts`), point the client at it,
  run list → read → categorize → summaries round-trip.
- Manual smoke for the log: `npx @modelcontextprotocol/inspector` against the stdio bin.

## Done when

- `pnpm --filter @mailminder/mcp-server test` green; workspace typecheck/test green.
- A Claude Code config snippet from the README, used verbatim, lists tools and reads the
  seeded demo mailbox.
- READONLY mode verified by test.
- No import of `better-sqlite3`, `@mailminder/server`, or `imapflow` anywhere in the
  package (reviewer will grep).

## Reviewer verification (in addition to REVIEW-PROTOCOL.md)

- Grep the package for direct DB/server imports (see above).
- Confirm settings tools are absent and secrets can't transit the MCP surface.
- Confirm the summaries route validates lengths and rejects unknown ids gracefully.
- Run the integration test and one live inspector session against the seeded server.

## Implementation status (Phase 1, PR #2, branch `phase-1-mcp-server`)

- [x] WI1 scaffold — `c79d4a7` (package, strict tsconfig, env surface; SDK ^1.30.0 + zod ^3.25)
- [x] WI2 typed client — `122c4f5` (bearer, `X-MailMinder-Client: mcp`, 15 s timeout, no retries)
- [x] WI3 nine tools + read-only mode — `1fee62e` (`registerTool`, annotations, destructive policy verbatim)
- [x] WI4 `POST /api/mailbox/summaries` — `716f16c` (zod limits per spec, unknown ids graceful)
- [x] Testing requirements — mocked-fetch unit tests, READONLY registration test, `tests/mcp-client.spec.ts`
      integration (real `createApp`, list → read → categorize → summaries), inspector smoke below
- [x] WI6 documentation — README MCP section + env table, `docs/architecture.md` MCP box, ROADMAP rows
- [x] Inspector manual smoke (2026-08-31, headless v2 CLI against the seeded server via the bin):
      `tools/list` returned the nine tools with annotations; `mail_overview` →
      `18 message(s), 7 unread, folders: Archive, INBOX. / IMAP: not configured / LLM: ollama/llama3.1`;
      `list_emails limit=3` and `read_email id=e_seed_1` returned seeded rows/body;
      `save_email_summary` → `Saved 1 summary(ies).`; with `MAILMINDER_MCP_READONLY=true` in the
      server config, `tools/list` returned exactly the five read tools. Done-when snippet
      check: the README Claude-Desktop command (`pnpm --silent --filter @mailminder/mcp-server start`)
      registered verbatim in an inspector catalog listed all nine tools — note plain
      `pnpm run start` prints its lifecycle banner on stdout, which corrupts MCP stdio
      framing, hence `--silent` in both README snippets.

## Review log

### Review 2026-08-31 — commit `7a9e70a` — VERDICT: PASS

Gates: typecheck ok (5/5 packages), tests 117 passed / 0 failed (shared 6,
**mcp-server 29**, agent-core 14, server 68), smoke ok — live inspector session
against the seeded server: `tools/list` → 9 tools with annotations; the README
command used verbatim (`pnpm --silent --filter @mailminder/mcp-server start`)
registered and answered; `mail_overview`, `list_emails limit=3`,
`read_email id=e_seed_1` all returned live seeded data; `save_email_summary` →
`Saved 1 summary(ies).` and the summary re-appeared on the next
`read_email id=e_seed_2`; READONLY config → exactly the 5 read tools, all
`readOnlyHint: true`.

#### Findings

(none — zero HIGH/MEDIUM/LOW; all six declared deviations verified as
justified, see Observations)

#### Observations (non-blocking)

- **Merge sequencing:** PR #2 was merged to main (`1dcd74b`,
  2026-09-01T00:13:48Z, account TheAmericanMaker) before any review verdict
  existed — no Review log section predated the merge. Head checks were green
  at merge time (run `33436799939` on `7a9e70a`, completed 2026-08-31T20:34Z)
  and the post-merge main run is green (`33453906851`). This review validates
  the merged tree retroactively; for future phases, merge only on a PASS
  verdict (ROADMAP process step 4).
- The one `cancelled` CI run (`33434589322`, head `1fee62e`) was superseded
  in-flight 43 s later by the `716f16c` run — non-red, and `1fee62e` is an
  ancestor of the green final head. Claim verified.
- The first two commits (`c79d4a7`, `122c4f5`) predate the PR's first
  `pull_request` run (pushes to non-main branches don't trigger the workflow);
  their cumulative tree first ran green at `716f16c` and every head from there
  to `7a9e70a` is green. Expected for the workflow's triggers.
- The dev-machine `.p1-store/` / `.p1-temp-install/` workaround left no
  tracked trace: repo-wide grep for `.p1*` over tracked files (incl.
  `.gitignore`) returns zero; the only residue was ungenerated `node_modules`
  bin shims on the dev machine, which a fresh `pnpm install --frozen-lockfile`
  rewrote (verified: 0 stale shims; install 1.4 s, 76 packages — the
  read-only store did not reproduce on the review machine).
- Spec deviation 2 verified in source: `tools.ts` imports only
  `MAIL_CATEGORIES` from shared and rebuilds the enum locally — shared's zod
  3.24 schemas are never cross-validated against the SDK's zod 3.25/v4.
- Spec deviation 5 verified: `packages/server/package.json` takes
  `@mailminder/mcp-server` + the SDK as **devDependencies only** (no runtime
  cycle), and `mcp-client.spec.ts` imports the `./client`/`./tools` subpaths —
  the package root (which boots stdio) is never imported.
- `summariesBody` entries has no `.max()` batch bound — consistent with the
  existing `actions`/`categories` routes (also unbounded, all behind loopback
  + bearer). A future hardening pass could bound batch sizes across all three.
- Cosmetic: `bin/mailminder-mcp.mjs` is committed 100644; pnpm chmods +x when
  linking the bin at install time, and every documented invocation goes
  through `node`/`tsx`, so nothing depends on the repo file mode.

#### Reviewer verification (spec list) — all performed

- Grep for `better-sqlite3|@mailminder/server|imapflow` in the package: zero
  matches (Done-when 4 met at grep level, not just import level).
- Settings tools absent: the registered surface is exactly the 9 spec tools;
  no tool reaches `/api/settings`; the only secret (MAILMINDER_TOKEN) exists
  solely as the `Authorization: Bearer` header — never logged (the boot line
  prints baseUrl + readonly only, to stderr) and never returned by any of the
  nine endpoints (server settings routes are not reachable from the MCP
  surface).
- Summaries route: 400 on >4000-char summary, >5 highlights, >500-char
  highlight, missing id, non-JSON body; unknown ids → 200 with only known ids
  saved (ghost-only batch → `{saved: 0}`) — all covered by the three route
  tests and verified in source (`app.ts` summaries route, zod limits exact).
- Integration test run as part of `pnpm test` (68/68 server incl. the 5-test
  MCP round-trip with Store-effect assertions and bad-token → `unauthorized`
  isError) plus the live inspector session described in Gates.

#### Criteria matrix

| Spec criterion | Met? | Evidence |
| --- | --- | --- |
| WI1: package `@mailminder/mcp-server`, bin `mailminder-mcp` | ✅ | `packages/mcp-server/package.json` (name, bin, scripts); `bin/mailminder-mcp.mjs` (tsx shim, stderr-only diagnostics) |
| WI1: deps SDK + zod + shared workspace; dev vitest/tsx | ✅ | `package.json` deps; SDK ^1.30.0, zod ^3.25 (deviation 2), shared `workspace:*` |
| WI1: tsconfig mirrors shared, fully strict | ✅ | extends `tsconfig.base.json`; `types: ["node"]` justified (node globals; deviation 3, `@types/node` declared, resolves from repo store — 0 files outside, `tsc --listFiles`) |
| WI1: env config (URL/TOKEN/READONLY) with spec defaults | ✅ | `src/config.ts` (+ 5 config tests); READONLY accepts `true`/`1` |
| WI2: bearer when set, `X-MailMinder-Client: mcp` on every request | ✅ | `client.ts:194-209` (header unconditional); `client.spec.ts` asserts both |
| WI2: JSON errors surfaced with server's message | ✅ | `ApiError` + `errorFrom` (non-JSON fallback); 2 tests incl. 409 message pass-through |
| WI2: 15 s timeout via `AbortSignal.timeout`, no retries | ✅ | `client.ts:204` (default 15 000 ms); no retry logic in the client |
| WI3: nine tools, zod input schemas, text results | ✅ | `src/tools.ts` (5 read + 4 mutating; `ALL_TOOL_NAMES`); live `tools/list` → 9 |
| WI3: `limit ≤ 100`, `total` reported, body clip 8000 | ✅ | tools.ts:84/109 (`.max(100)`), `format.ts` `READ_BODY_MAX_CHARS = 8000` + clip test |
| WI3: annotations (`readOnlyHint`/`destructiveHint`) | ✅ | read tools `readOnlyHint: true`; `apply_email_actions` `destructiveHint: true` (test asserts both) |
| WI3: no settings tools ever | ✅ | surface read in full — no settings tool; 9-tool live list |
| WI4: `POST /api/mailbox/summaries` (the only server change) | ✅ | `app.ts` +28 lines: route + schema only; `services.backend.saveSummaries`; `{saved}` |
| WI4: zod limits (summary ≤ 4000, highlights ≤ 5 × 500) | ✅ | `summariesBody` exact; 5×400-rejection tests; tool schema mirrors |
| WI4: unknown ids rejected gracefully + server test | ✅ | FK-safe filter → `{saved}` (ghost-only → `{saved: 0}`); 3 route tests |
| WI5: destructive policy verbatim in the description | ✅ | `tools.ts:207`; test asserts the exact sentence |
| WI5: READONLY removes the 4 mutating tools (not stubs) | ✅ | `if (!readOnly)` registration; surface test (absent) + live inspector (5 tools) |
| WI6: README MCP section (snippets, env table, readonly) | ✅ | Claude Code + Claude Desktop snippets (`--silent`), env table, destructive note |
| WI6: architecture.md MCP box (thin client, one writer) | ✅ | "The MCP bridge (Phase 1)" section |
| WI6: root `pnpm dev` unchanged | ✅ | root `package.json` not in the diff |
| T: unit tests per tool vs mocked fetch (happy/error/zod) | ✅ | `client.spec.ts` (7) + `tools.spec.ts` (17, incl. 6 zod rejections) |
| T: READONLY registration test | ✅ | `tools.spec.ts` "mutating tools are absent entirely" |
| T: integration via real `createApp`, list→read→categorize→summaries | ✅ | `mcp-client.spec.ts` (5): real app + Store + HTTP, Store-effect assertions, bad-token |
| T: manual inspector smoke for the log | ✅ | implementer log + this review's own live session (see Gates) |
| Done-when 1: package test green; workspace typecheck/test green | ✅ | typecheck 5/5; tests 117/117 on review rerun |
| Done-when 2: README snippet verbatim lists tools + reads seeded mailbox | ✅ | live: config carries the README command verbatim; 9 tools; overview/list/read all answered with seeded data |
| Done-when 3: READONLY verified by test | ✅ | unit test + live inspector both |
| Done-when 4: no better-sqlite3 / @mailminder/server / imapflow in package | ✅ | grep zero matches; server's MCP use is devDeps-only |

### Review 2026-09-02 — head `47a69de` — VERDICT: PASS

Gates: typecheck ok (5/5 packages), tests 139 passed / 0 failed (shared 6,
**mcp-server 31**, agent-core 23, server 79) — my own rerun on a clean
checkout of `47a69de`; CI already verified green on all three heads
(`e4670c0`, `d2267d8`, `47a69de`) per PR #5 and not re-fetched.

#### Findings

0 findings

#### Checklist verification (P1 follow-up items, dogfood 2026-09-02)

- **apply_email_actions read-marking:** exactly one sentence added per
  surface — "Archive and delete also mark the messages as read." —
  agent-core `src/tools.ts:250`, MCP `src/tools.ts:210` (appended LAST on
  the MCP surface); the README's quoted span ("delete moves messages to the
  local Trash folder (recoverable); move changes folders. The client should
  confirm destructive batches with the user.") remains an exact contiguous
  substring of the new MCP description (README:282–284).
- **set_email_category read-first:** one added sentence per surface —
  agent-core `src/tools.ts:201`, MCP `src/tools.ts:169`; execute handlers
  unchanged, no enforcement logic added.
- **mail_overview mode flag:** one "Mode:" line per surface — MCP
  `src/tools.ts:73` from its own `readOnly` config (`read-only`/`read-write`),
  agent-core `src/tools.ts:83` always `Mode: read-write`; string
  concatenation only — no JSON blob, no new API field.
- **Timestamps:** seconds-only in both `listItemLine` renderings via
  `toSeconds` (agent-core `src/tools.ts:28,32–34`; MCP `src/format.ts:28,32–34`);
  rendering only — the diff touches none of store.ts/backend.ts/app.ts/
  client.ts; `read_email` still returns the full timestamp (agent-core
  `src/tools.ts:191`, MCP `src/tools.ts:143`).
- **Scope:** the diff is exactly the four items + tests (5 files: 3 src,
  2 test); nothing under `use_for_agent_core/` or `packages/harness/`.
- **Tests:** new tests pin the new behavior (agent-core `tests/tools.spec.ts`
  new, 4 tests: both description pins, mode line, second-only rendering;
  MCP `tests/tools.spec.ts` +2 tests: set_email_category description,
  read-only overview mode; plus millisecond-trimming assertions in the
  list_emails test). The re-shaped MCP apply_email_actions assertion
  (`tests/tools.spec.ts:135–137`, three `toContain`s) still pins all three
  sentences: Trash sentence, confirm sentence, new read-marking sentence.
  No other assertion weakened or deleted.
