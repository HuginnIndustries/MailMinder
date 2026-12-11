# MailMinder Code Review — 2026-08-29

> **Re-review verdict (2026-08-29, commit `fd2929a`): ALL 23 FINDINGS VERIFIED FIXED.**
> Independently confirmed: typecheck + 59 tests green, vendored trees untouched, live
> smoke test passed (secret-mask round-trip preserves stored secrets; `{items,total}`
> wire shape live; special-use trash resolution; per-folder `mailboxOpen` before mirror
> ops; UI actions routed through the mirroring backend; soft delete recoverable).
> The rewritten `imap-mirror.spec.ts` fake now enforces the selected-mailbox contract
> instead of encoding the old bugs. Nothing from the "do not fix" list was disturbed.
>
> **Follow-ups for a future pass (new, minor — not regressions):**
> 1. `Store.queryRows`/`countList` fall through from FTS to LIKE whenever FTS returns
>    zero rows — a legitimately empty FTS page (e.g. paging past the last match) re-runs
>    as a LIKE query and can return a different result set, so page contents and `total`
>    can disagree at the boundary. Distinguish "FTS unusable" from "FTS matched nothing".
> 2. `upsertEmail` no longer updates `folder`/`uid` on a `message_id` conflict (the L10
>    fix). Consequence: a move made server-side in another mail client is never reflected
>    locally — the local row keeps the stale folder and a dead UID (mirror ops on it
>    silently no-op). Acceptable for now; document it or handle folder changes explicitly.
> 3. M1 was closed via the sanctioned interim option (soft delete to local Trash), not
>    the full user-approval flow. A prompt-injected delete still executes without
>    confirmation — it is merely recoverable now — and `move` remains ungated. Wiring the
>    vendored `user-approval` package into the spine is still the durable fix.

Findings from a full review of `packages/server`, `packages/agent-core`, `packages/shared`,
and `apps/web` (commit `75c714c`). Work through the findings in order — HIGH first.
Each finding has **Fix** guidance and **Done when** acceptance criteria.

Rules for the fixing agent:

- Do not touch `use_for_agent_core/**` (pristine upstream) or `packages/harness/**`
  (vendored — changes there belong upstream or in `scripts/vendor-harness.mjs`).
- Keep `pnpm test` and `pnpm typecheck` green after every fix.
- When a finding says a test encodes a bug, fix the test *and* the code — do not
  adjust the test to keep the broken behavior passing.
- Update README.md / docs/architecture.md wherever a fix changes documented behavior.

---

## HIGH

### H1. IMAP action mirroring never works (three independent defects)

Everything the app "mirrors" to the real mailbox silently fails. Three separate causes:

**H1a. No mailbox is ever selected.**
`ImapSyncer.mirrorActions` (`packages/server/src/imap.ts:220-257`) calls
`messageFlagsAdd` / `messageFlagsRemove` / `messageMove` without ever calling
`mailboxOpen`. imapflow message commands require a selected mailbox; `sync()` closes
the mailbox when it finishes. Every mirror call throws and is swallowed by the
per-message `catch {}` — so flags, archives, moves, and deletes never reach the server.

- **Fix:** group the actions' target emails by their stored folder (the store knows each
  email's folder), `mailboxOpen(folder)` before operating on that folder's UIDs, and close
  after. Remember UIDs are per-mailbox — a UID is only valid inside the folder it was
  synced from.
- **Done when:** with a mailbox open-state-aware fake client (see H1d), mirroring a
  `read` action calls `mailboxOpen('INBOX')` before `messageFlagsAdd`, and an op
  attempted with no mailbox selected fails the test.

**H1b. The web UI's action endpoint skips mirroring entirely.**
`POST /api/mailbox/actions` (`packages/server/src/app.ts:196-201`) calls
`store.applyActions(...)` directly. The mirroring backend built in
`packages/server/src/index.ts:45-47` is only used by the agent tools. So nothing a user
does in the inbox UI (archive, delete, flag, mark read) is ever mirrored.

- **Fix:** route the endpoint through `services.backend.applyActions(...)` instead of
  the raw store.
- **Done when:** the route handler no longer references `store.applyActions`.

**H1c. Delete mirroring is structurally impossible.**
`createMailBackend.applyActions` (`packages/server/src/backend.ts:36-43`) runs
`store.applyActions` first — which `DELETE`s the rows, including their `uid` column —
then calls `imap.mirrorActions`, which looks UIDs up via `store.uidsFor`. For `delete`
actions the UIDs are already gone, so the mailbox copy is never touched.

- **Fix:** resolve the id→UID/folder map (or run the mirror step) *before* applying the
  local delete. Keep the best-effort semantics: a mirror failure must not fail the local
  operation.
- **Done when:** a test deletes an email through the backend and the fake client still
  receives the move-to-trash call with the correct UID.

**H1d. Deleting moves mail to a literal folder named `\Trash`.**
`packages/server/src/imap.ts:246` calls `this.move(client, uid, '\\Trash')`. imapflow's
`messageMove` does **no** special-use resolution — `normalizePath` treats `\Trash` as a
plain mailbox name. On failure, `move()` then *creates a mailbox literally named*
`\Trash` (`imap.ts:259-267`). The existing test **asserts this bug**
(`packages/server/tests/imap-mirror.spec.ts:107` expects the `'\\Trash'` literal).

- **Fix:** resolve the real trash folder via `client.list()` special-use flags
  (`\Trash` attribute) or imapflow's `specialUse` mailbox info, falling back to a
  sensible name (`Trash`) if none is advertised. Update the test to assert the resolved
  path, and rebuild the fake client so it models selected-mailbox state (ops throw unless
  a mailbox is open) instead of mocking the four methods in isolation.
- **Done when:** no `'\\Trash'` string literal is passed as a mailbox path anywhere in
  `packages/server/src`.

### H2. Saving settings destroys the stored IMAP password

`GET /api/settings` masks the password as the literal string `'••••'`
(`packages/server/src/app.ts:86`). The settings page prefills its form with that masked
value (`apps/web/app/app/settings/page.tsx:99`), and on save sends every non-empty field
(`settings/page.tsx:138`). The server persists any non-empty `imap_pass`
(`packages/server/src/app.ts:340`) — so **any save on the IMAP card replaces the real
password with `••••`** and breaks sync.

- **Fix (both ends):** the web form must not prefill the password field with the mask
  (keep it empty with a "leave blank to keep current" placeholder), and the server must
  additionally ignore an incoming `imap_pass` equal to the mask sentinel as
  defense-in-depth.
- **Done when:** saving the settings form without typing a new password leaves the stored
  `imap_pass` unchanged (add a server test for the sentinel case).

### H3. LLM API key served in plaintext

`publicSettings` (`packages/server/src/app.ts:84-97`) masks only `imap_pass`;
`llm_api_key` is echoed verbatim on every `GET /api/settings` and held in the web form's
state (`apps/web/app/app/settings/page.tsx:106`).

- **Fix:** mask `llm_api_key` the same way as `imap_pass` (masked when set, empty
  otherwise; empty-on-save keeps the stored value). Apply the same H2 form/sentinel fixes
  to this field.
- **Done when:** `GET /api/settings` never returns the raw key, and saving other LLM
  fields does not clobber the stored key.

---

## MEDIUM

### M1. No approval gate on destructive agent actions (prompt-injection exposure)

The harness ships a `user-approval` package and it **is vendored**
(`packages/harness/core/user-approval`, copied by `scripts/vendor-harness.mjs`), but the
spine never plugs it in (`packages/agent-core/src/spine.ts:76-105`). The only guard on
`apply_email_actions { action: "delete" }` is a sentence in the persona
(`packages/agent-core/src/persona.ts:21`). Email bodies are untrusted input that flows
into the model via tool results — a malicious email can instruct the model to delete
mail, and local delete is a hard `DELETE FROM emails` that sync never repairs (cursors
only move forward).

- **Fix:** wire the vendored user-approval flow into the spine and require approval for
  `delete` (and ideally `move`) actions, surfacing the approval request through the
  session-event → SSE bridge so the web chat can render an approve/deny prompt. If the
  full flow is too large for one pass, an interim hardening is acceptable: make the
  `delete` action soft (move to a local Trash folder) so nothing is unrecoverable, and
  say so in the tool description.
- **Done when:** a turn where the model emits a delete action does not remove mail
  without an explicit approval step (or, interim: delete is demonstrably recoverable),
  covered by a spine-level test.

### M2. Search + folder filter breaks pagination

`Store.list` (`packages/server/src/store.ts:314-316`): when both `query` and `folder`
are set, it applies `LIMIT/OFFSET` via `listRows(options)` *first* and then intersects
with the search hits. Pages can be empty while matches exist beyond the first window;
`search()` also caps candidates at 200 before the intersection.

- **Fix:** intersect first, paginate last — filter the FTS hits by folder (and
  unread/category) and then apply offset/limit, mirroring the no-folder branch.
- **Done when:** a store test with >1 page of matches in a folder returns correct results
  for page 2.

### M3. Documentation contradicts the code

1. README documents env var `MAILMINDER_IMAP_INITIAL_SYNC_LIMIT`; the code reads
   `MAILMINDER_IMAP_LIMIT` (`packages/server/src/config.ts:66`). Pick one (prefer the
   documented name) and align.
2. README and `docs/architecture.md` list seven tools including `get_stats`, with names
   `set_categories` / `save_summaries` / `apply_actions`. The real tools
   (`packages/agent-core/src/tools.ts`) are `mail_overview`, `list_emails`,
   `search_emails`, `read_email`, `set_email_category`, `save_email_summary`,
   `apply_email_actions` — and there is **no stats tool at all**, even though
   `MailBackend.stats` exists and the persona implies analytics questions are answerable.
   Either add a `get_mail_stats` tool or fix the docs (adding the tool is preferred —
   the backend method is already there).
- **Done when:** every tool named in README/docs exists with that exact name, and the
  documented env var is the one the code reads.

### M4. Web: first-load 401 race with `?token=`

`captureToken()` runs in the *layout's* effect (`apps/web/app/app/layout.tsx:40-42`),
but React runs child effects before parent effects — so page-level fetches
(`apps/web/app/app/inbox/page.tsx:103-107,130-132`, same for settings/analytics/agent)
fire before the token is in localStorage. With `MAILMINDER_TOKEN` set, deep links 401
and the page shows a persistent error.

- **Fix:** capture the token synchronously before the first fetch — e.g. call
  `captureToken()` at module scope in `lib/api.ts` (guarded for SSR) or inside
  `authHeaders()` on first use.
- **Done when:** loading `/app/inbox?token=X` cold performs its first API call with the
  Authorization header set.

### M5. Web: stale-response race in the inbox loader

`load()` in `apps/web/app/app/inbox/page.tsx:109-128` has no AbortController, sequence
counter, or `active` flag. Changing filters while a slower request is in flight lets the
stale response resolve last and overwrite `items` with results for the wrong filter.
(The pattern is already done correctly in `apps/web/app/app/layout.tsx:44-63`.)

- **Fix:** track a request sequence number (or AbortController) and ignore/abort
  out-of-date responses.

### M6. Web: hard truncation at 200 messages, no pagination

`apps/web/app/app/inbox/page.tsx:76` sets `PAGE_SIZE = 200` and never passes `offset`;
the server caps `limit` at 200. Mailboxes with more messages silently truncate, and the
header presents `items.length` as the total. `MailListOptions.offset` is dead surface.

- **Fix:** add paging controls (or infinite scroll) using `offset`, and stop presenting
  the page size as the mailbox total.

### M7. Web: bulk selection survives filter changes

`selected` (`apps/web/app/app/inbox/page.tsx:93`) is never pruned when the folder,
category, or search results change. A user can select messages, switch folders, and
"Delete" acts on messages that are no longer visible; the confirm dialog only shows a
count.

- **Fix:** prune `selected` to ids present in the current `items` whenever `items`
  changes (or clear selection on filter change).

### M8. Strict OpenAI-compatible endpoints may reject tool-result messages

`serializeUserMessage` (`packages/agent-core/src/llm/serialize.ts:26-45`) emits the user
text part *before* the `role: 'tool'` messages from the same harness message. The
OpenAI contract requires `tool` messages to immediately follow the `assistant` message
that carried the `tool_calls`. Ollama tolerates the interleaving; vLLM/OpenAI-strict
servers can 400.

- **Fix:** emit tool-result messages first, then the user text, in
  `serializeUserMessage`. Update `packages/agent-core/tests/serialize.spec.ts`
  accordingly.

---

## LOW

- **L1. N+1 + re-prepared statement in listings:** `Store.listRows`
  (`packages/server/src/store.ts:302-306`) runs (and re-`prepare`s) a `summaries`
  lookup per row. Use a single `LEFT JOIN summaries` (or one `IN` query) instead.
- **L2. Full FTS rebuild on every boot:** `rebuildFts` (`store.ts:129-131,168`) issues
  `INSERT INTO emails_fts(emails_fts) VALUES ('rebuild')` at every startup. Rebuild only
  when the FTS table was just created (or on an explicit flag).
- **L3. Sync cursor never passes unparseable messages:** in `ImapSyncer.sync`
  (`packages/server/src/imap.ts:126-136`) a message whose `storeMessage` fails is
  refetched on every sync forever, and the failure is invisible (`storeMessage`
  swallows it). Advance the cursor to `maxUid` after a folder completes, and count
  parse failures in `FolderSyncResult`.
- **L4. Boot uses a 100 ms sleep to "settle" plugins:**
  `packages/server/src/agent-runtime.ts:85`. If the harness exposes a readiness signal
  (e.g. awaiting the plugin fiber / `ctx.lifecycle` start), use it; otherwise document
  why the sleep is needed.
- **L5. Bearer-token comparison is not constant-time** (`packages/server/src/app.ts:139`)
  and the token is accepted in the query string (logged by proxies). Use
  `crypto.timingSafeEqual` and consider dropping `?token=` on non-SSE routes now that the
  web client uses headers everywhere.
- **L6. Two conflicting global stylesheets:** `apps/web/app/layout.tsx` imports
  `@/styles/globals.css` (line 2) *and* `./globals.css` (line 34, a stray import after
  the export). The second wins; the blue theme in `styles/globals.css` is dead. Keep
  `app/globals.css` (the analytics charts need its `--chart-*` vars), delete the other,
  and remove the stray import position.
- **L7. Web dead weight:** ~10 unused deps in `apps/web/package.json`
  (`react-hook-form`, `@hookform/resolvers`, `zod`, `embla-carousel-react`, `input-otp`,
  `react-day-picker`, `react-resizable-panels`, `vaul`, `cmdk`, unused Radix pkgs),
  duplicated hooks (`components/ui/use-mobile` vs `hooks/use-mobile`, ditto
  `use-toast`), and two toast systems (radix toast unused; sonner is mounted).
- **L8. Agent chat history is client-state only:** persisted sessions reappear in the
  sidebar after reload but render "This chat is empty"
  (`apps/web/app/app/agent/page.tsx:62`). Either hydrate history from the server (the
  JSONL session log exists) or don't list sessions this client didn't create.
- **L9. SSE readers never aborted:** no caller of `lib/api.ts`'s stream helper passes a
  signal (`apps/web/app/app/agent/page.tsx:173`, `apps/web/app/app/inbox/[id]/page.tsx:130`);
  navigating away mid-turn leaks the reader and fires setState on unmounted components.
  Pass an AbortController from a `useEffect` cleanup.
- **L10. Duplicate message across folders ping-pongs:** upsert conflicts on `message_id`
  overwrite `folder` (`packages/server/src/store.ts:231-245`), so a message present in
  two synced folders flips between them on alternate syncs. Consider keying on
  `(message_id, folder)` or ignoring folder changes from sync when the message already
  exists in a non-synced folder.
- **L11. Dead/unused code:** `created` variable in `packages/server/src/app.ts:250-256`
  is assigned and never read; client SSE parser's `done` branch is unreachable
  (`apps/web/lib/api.ts:208-211` skips `{}` payloads before checking `type === 'done'`).
- **L12. Sessions vanish on LLM settings change:** `restartAgentRuntime`
  (`packages/server/src/index.ts:58-68`) shuts down the runtime and drops the session
  map; open chats disappear from `listSessions`. At minimum surface this in the UI;
  ideally re-create handles from the persisted session logs.

---

## Not broken — do not "fix"

- **XSS posture is correct:** `bodyHtml` is stored but never rendered; all untrusted
  content goes through JSX text nodes. Keep it that way — do not introduce any HTML
  rendering of email content.
- The Next.js `/api` proxy rewrite, the SSE frame format, SQL parameterization
  throughout the store, the vendoring script, and the LLM adapter's SSE/translate stack
  are all sound.
- `doSTARTTLS` is a real imapflow option; the TLS mode mapping in
  `imapConfigFromSettings` is fine.

## Verification checklist (run after fixes)

```sh
pnpm typecheck
pnpm test
pnpm --filter @mailminder/server dev   # boots, seeds, /api/health responds
```

Plus the new tests required by H1, H2, M1, M2, and M8 above.
