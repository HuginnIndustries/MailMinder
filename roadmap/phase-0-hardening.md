# Phase 0 — Hardening & the approval flow

Prerequisite phase. Closes the three follow-ups recorded at the top of `CODE_REVIEW.md`
and wires the vendored `user-approval` package into the spine. Nothing in Phases 1–5 may
expose destructive actions to a new surface until this lands.

Read the **Global guardrails** in `ROADMAP.md` first. Branch: `phase-0-hardening`.

---

## Work item 1 — FTS/LIKE boundary correctness

**Problem.** `Store.queryRows` and `Store.countList`
(`packages/server/src/store.ts`) fall through from FTS to LIKE whenever the FTS query
returns zero rows. A legitimately empty FTS page (paging past the last match) re-runs as
a LIKE query, which can match a *different* set — page contents and `total` can disagree
at the boundary, and page N+1 can contain items page N's count said don't exist.

**Fix.** Distinguish three cases explicitly:

1. **FTS unusable** — `hasFts` is false, or `toFtsQuery` returns null, or the FTS
   statement throws. → use LIKE.
2. **FTS usable, zero matches** — trust it. Return the empty page / zero count.
   Do **not** fall through to LIKE.
3. **FTS usable, matches** — current behavior.

Implement by making the FTS attempt return `EmailRow[] | null` (null = unusable) instead
of overloading the empty array. Apply the identical decision to `countList` so pages and
totals always come from the same engine for the same query.

**Done when:**
- A store test seeds >1 page of FTS matches, requests the page past the end, and gets
  `[]` while `countList` still reports the true total (no LIKE contamination).
- A store test with a query full of FTS metacharacters still gets LIKE results
  (case 1 preserved).

## Work item 2 — Reflect server-side moves without reintroducing ping-pong ✅ (done `8086be4` + `cad975a`)

**Problem.** The L10 fix stopped updating `folder`/`uid` on a `message_id` conflict, so a
move made in another mail client is never reflected locally: the local row keeps a stale
folder and a dead UID (mirror ops on it silently no-op forever).

**Fix — introduce a locations table** so sync facts and user-facing state stop sharing
one column:

```sql
CREATE TABLE IF NOT EXISTS message_locations (
  email_id TEXT NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
  folder TEXT NOT NULL,
  uid INTEGER NOT NULL,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (email_id, folder)
);
```

- During sync (`storeMessage`), upsert the location `(email_id, folder, uid, now)` for
  every stored message. Keep `emails.folder` behavior exactly as it is today (local truth,
  not overwritten by sync).
- `Store.targetsFor` resolves mirror targets from `message_locations` (most recent
  `last_seen_at` wins when a message exists in several folders), falling back to
  `emails.uid`/`emails.folder` for rows that predate the table.
- Migration: on schema init, backfill `message_locations` from existing
  `emails(id, folder, uid)` where `uid IS NOT NULL`.
- Keep `emails.uid` column for now (compat), but new code reads locations.

This fixes stale-UID mirroring without letting sync overwrite local folder moves — the
ping-pong stays dead because `emails.folder` is still never touched on conflict.

**Done when:**
- Test: message synced in INBOX, then (simulated) re-synced from `Archive` with a new
  UID — `targetsFor` returns the Archive location; `emails.folder` is unchanged.
- Test: backfill populates locations for a pre-existing row.
- `imap-mirror.spec.ts` still passes with targets sourced from locations.

## Work item 3 — Wire the user-approval flow (the durable M1 fix)

**Problem.** `apply_email_actions` executes `delete` and `move` with no confirmation.
Soft delete made it recoverable; it did not make it authorized. Email bodies are
untrusted input — a prompt-injected instruction can still move/trash mail silently.

**Fix.** Wire the vendored `@deepseek-ai/dsh-user-approval` package
(`packages/harness/core/user-approval` — read its `src/index.ts` and `src/types.ts`
first to learn the actual API; do not guess) into the spine and the SSE bridge:

1. **Spine** (`packages/agent-core/src/spine.ts`): register the user-approval plugin.
   Add `approvals?: { require: MailActionKind[] }` to `MailSpineConfig`
   (default `['delete', 'move']`).
2. **Tool gate** (`packages/agent-core/src/tools.ts`): in `apply_email_actions`'
   execute, when any batch entry's action is in the configured require-list, request
   approval through the harness service before calling the backend. Denied → return a
   per-id result `{ applied: false, error: 'denied by user' }`; never throw.
3. **SSE bridge** (`packages/server/src/agent-runtime.ts` + `app.ts`): map the harness
   approval-request event to a new SSE event
   `{ type: 'approval-request', approvalId, summary }` and add
   `POST /api/sessions/:id/approvals/:approvalId { approve: boolean }` to resolve it.
   Add a server-side timeout (default 120 s) that auto-denies.
4. **Web chat** (`apps/web/app/app/agent/page.tsx` + `lib/api.ts`): render an
   approval card (action summary, message count, Approve / Deny buttons) when the event
   arrives; call the resolve endpoint. While an approval is pending the input stays
   disabled (`running` already covers this).
5. **Config escape hatch:** settings key `approvals_mode: 'required' | 'off'`
   (default `required`). `off` restores today's behavior for headless/demo use — but the
   default ships safe.

If the vendored package's API genuinely cannot support this flow, stop and record why in
the Review log rather than building a look-alike from scratch — a hand-rolled approval
service is a review finding, not a fallback.

**Done when:**
- Spine test: a scripted turn that emits a `delete` action produces an approval request;
  approving applies the action, denying returns `applied: false` and the mail is
  untouched. Both paths tested.
- Server test: the SSE stream carries `approval-request` and the resolve endpoint
  round-trips; timeout auto-denies.
- `archive`, `read`, `flag`, categorize, summarize require **no** approval (test this —
  the gate must not make the safe verbs annoying).
- Persona (`persona.ts`) and tool description updated to say delete/move prompt the user
  for confirmation.

## Explicitly out of scope

- No MCP work (Phase 1). No new tools. No schema changes beyond `message_locations`.

## Reviewer verification (in addition to REVIEW-PROTOCOL.md)

- Try to construct a page/total disagreement at the FTS boundary; it must be impossible.
- Confirm approval defaults are ON and the deny path leaves the store byte-identical
  (compare row counts + folders before/after).
- Confirm no new code path lets the model reach the Store directly.

---

## Spec amendments (2026-08-30, review)

Commit `f17bcc7` implemented WI1 and WI3 ahead of the branch process. Where its design
deviates from the original text above, the **shipped design wins** — it is grounded in
the actual vendored API, which this spec explicitly told the implementer to prefer:

- **Wire shape:** `POST /api/sessions/:id/approval { callId, decision: 'allow'|'deny' }`
  (not the spec's guessed `approvalId`/`{approve}`). SSE event is
  `{ type: 'approval-request', callId, toolName, reason }`.
- **Denial semantics:** a deny refuses the **whole** `apply_email_actions` call (the
  vendored ask flow's behavior), not per-id `{ applied: false }` results. Accepted.
- **Config:** always-on gating with no `approvals` config / `approvals_mode` settings
  key. Accepted as the default posture; the escape hatch is **dropped as a requirement**
  (revisit only if a headless deployment actually needs it — the vendored `'never'`
  policy is the mechanism if so).

## Remaining Phase 0 work (required before Phase 0 can PASS)

- ✅ **WI2 — done on `phase-0-hardening` (`8086be4`, tie-break fix `cad975a`).**
  `message_locations` per the spec: schema as written, sync-time upsert in
  `storeMessage` (`Store.recordLocation`), `targetsFor` resolves the most recent
  `last_seen_at` (rowid tie-breaks same-millisecond writes) with the
  `emails.uid`/`emails.folder` fallback, idempotent backfill on schema init, and
  the three Done-when tests (imap-mirror.spec.ts passes unchanged). One
  implementation refinement: the backfill skips any email that already has a
  location row, so re-opening a database can never re-seed the stale visible
  folder with a fresh timestamp. `emails.folder` behavior is unchanged (L10).
- ✅ **R1 — done on `phase-0-hardening` (`0bafa49`).** Early decisions are now
  accepted only for callIds announced via `approval/asked` to the same session
  (new `ApprovalLedger`); the announcement drops at question settlement, so a
  recycled callId cannot auto-approve. Unannounced callId → 409, nothing
  stored. TTL 5 min → 5 s; maps bounded by open questions + lazy TTL purge.
  All three Done-when tests plus six lifecycle tests in
  `tests/approval-ledger.spec.ts`. R2 docstring updated in the same commit.

## Review log

### Review 2026-08-30 — commit f17bcc7 — VERDICT: PASS for WI1/WI3 scope, Phase 0 still open (WI2 + R1)

Gates (independent rerun): typecheck 4/4, tests 68/68, vendored trees untouched.
Verified: FTS-authoritative rule applied consistently to `queryRows`, `countList`, AND
`search()` (more than the spec asked); gate implemented at the vendored
`tools/pre-execute` seam returning a real `PreToolDecision 'ask'`; ApprovalService
fail-closed (`'unavailable'`) confirmed in vendored source; runtime answerer denies on
no-session, no-listener, last-listener-disconnect, session-delete, abort-signal, and
120 s timeout; deny path covered by spine test asserting the batch was refused;
non-destructive verbs stay ungated (regression test present); web dialog treats dismiss
as deny with double-fire guard and correct retry-on-POST-failure re-arm.

#### Findings

**R1 (MEDIUM). Early-approval stash accepts decisions for callIds that were never asked
— including future ones.**
- Evidence: `AgentRuntime.resolveApproval` (packages/server/src/agent-runtime.ts) stashes
  any unmatched `{callId, decision}` into `earlyApprovals` and returns `true`; the
  endpoint therefore returns 200 for arbitrary callIds (its own docstring's 409 branch is
  nearly unreachable). Entries live 5 minutes (checked only on take) and are evicted only
  on take/session-end, so the map also grows unboundedly on garbage input.
- Why it matters: tool callIds are generated by the model/backend and some
  OpenAI-compatible servers emit predictable or recycled ids (`call_0`, sequential). A
  stale or duplicated client POST of `allow` can silently pre-approve a *different*
  future destructive batch within the TTL — weakening the one-shot property of the
  flagship safety feature.
- Fix: track callIds actually announced via `approval/asked` for the session (the SSE
  fan-out already sees them) and accept early decisions **only** for announced ids;
  reject others with 409 (making the docstring true). Shrink the TTL to seconds — the
  legit race it covers is in-process and sub-millisecond. Cap or drop the map size.
- Done when: a POST for an unannounced callId returns 409 and stores nothing; a test
  covers announced-but-not-yet-registered (the real race) and the
  recycled-id-after-answer case (must NOT auto-approve).
- **CLOSED on `phase-0-hardening` (`0bafa49`)** — announce-gated `ApprovalLedger`;
  all three Done-when tests pass (unannounced → 409/no-stash; announced race
  resolves; recycled id after answer does not auto-approve), TTL 5 s, maps
  bounded by open questions with lazy purge.

**R2 (LOW). Endpoint docstring and agent report overstate the 409 behavior** — resolved
automatically by R1's fix; keep the docstring in sync.
**CLOSED with R1 (`0bafa49`)** — the endpoint docstring now lists the conditions that
actually produce 409 (unannounced here, already settled, or another session's question).

#### Criteria matrix (shipped scope)

| Criterion | Met? | Evidence |
| --- | --- | --- |
| FTS empty page ≠ LIKE fallback; pages/totals agree | ✅ | store.ts queryRows/countList/search + new store tests |
| Metacharacter queries still get LIKE (case 1) | ✅ | toFtsQuery-null and throw paths preserved, tested |
| Approve path applies, deny path refuses, both tested | ✅ | spine.spec.ts:421,563 |
| Fail-closed with no answerer | ✅ | spine.spec.ts:500 + vendored `'unavailable'` chain |
| Safe verbs never ask | ✅ | non-gated regression test; `GATED_ACTIONS = {delete, move}` |
| Persona + tool description updated | ✅ | persona.ts, tools.ts description |
| Timeout auto-deny | ✅ | 120 s `finish('rejected')`, unref'd timer |
| WI2 `message_locations` | ✅ | `8086be4` + `cad975a`: schema per spec, `recordLocation` in `storeMessage`, `targetsFor` (newest `last_seen_at`, rowid tie-break, `emails` fallback), idempotent backfill, 3 new store tests; imap-mirror.spec.ts unchanged |

### Review 2026-08-30 — commit 79a5e6c — VERDICT: PASS

Scope of this round: WI2 + R1 (branch `phase-0-hardening`, `79818c3..79a5e6c`:
`8086be4`, `cad975a`, `0bafa49`, `79a5e6c`). WI1/WI3 already PASSed at `f17bcc7`
(entry above); this round's diff touches none of their code paths.

Gates (independent rerun): typecheck 4/4 ok, tests 80 passed / 0 failed
(shared 6, agent-core 14, server 60 — incl. store 24, approval-ledger 9,
imap-mirror 12), smoke ok (real server on a scratch data dir at port 18791,
mock OpenAI-compatible LLM at 18790 — 14/14 checks, details below).

Guardrail sweep: `git diff --name-only 79818c3..79a5e6c` clean — nothing under
`use_for_agent_core/` or `packages/harness/`; the only
`dangerouslySetInnerHTML`/`srcDoc` hit remains the pre-existing stock `chart.tsx`;
no Store/DB/fs/network access in model-facing tool code; secrets contract
untouched.

#### Findings

**R3 (LOW). The WI2 backfill test cannot fail if the backfill is missing.**
- Evidence: store.spec.ts:425-467 — both assertions go through `targetsFor`, whose
  `emails` fallback (store.ts, `SELECT id, uid, folder FROM emails … AND uid IS NOT
  NULL` for ids with no location row) returns exactly `{uid: 7, folder: 'INBOX'}` for
  `old_1` and nothing for `old_2` (uid NULL) even when `message_locations` is empty.
  Verified by reading the fallback: a no-op `backfillLocations()` leaves both
  assertions green.
- Why it matters: the Done-when bullet is "backfill populates **locations**", but the
  test only pins the identical observable output, so the migration path is not
  actually pinned.
- Fix: after opening the legacy DB, assert the table directly, e.g.
  `expect(legacy.prepare('SELECT email_id, folder, uid FROM message_locations').all())`
  to equal `[{ email_id: 'old_1', folder: 'INBOX', uid: 7 }]` and to contain no row
  for `old_2`.
- Done when: the test fails when `backfillLocations()` is disabled (no-op).

Observations (noted, not findings):
- The rowid tie-break is correct for the realistic two-folder same-millisecond case; a
  theoretical third write inside the same millisecond would keep the upserted row's old
  rowid — unreachable on today's single-writer sync path.
- A stray `approval/asked` landing after `deleteSession` + `forfeit()` can leave an
  announced marker — harmless: the endpoint 404s unknown sessions before touching the
  ledger, and the announced map is bounded by open questions.
- A stale POST arriving inside a recycled question's pending window is
  indistinguishable from a legitimate decision — outside R1's contract (announce gate +
  drop-at-settlement).
- The implementer's four declared deviations are defensible: the backfill `NOT EXISTS`
  guard is load-bearing (pinned by store.spec.ts:469-482), the rowid tie-break is
  correct in practice, `forfeit()` fail-closes the refused-question hole, and the
  two-commit WI2 is process-fine.

Live smoke (step 6): booted
`MAILMINDER_DATA_DIR=<scratch> MAILMINDER_PORT=18791 pnpm --filter @mailminder/server
dev` against a mock OpenAI-compatible server (only the model is scripted; server, spine,
runtime, SSE bridge and store are the real code), and drove two agent turns through the
real `POST /api/sessions/:id/messages` stream:
- `approval-request {callId, toolName, reason}` arrived over the wire for a scripted
  `delete`;
- unannounced callId → 409 `no open approval for this call`; a different session's
  decision for the announced callId → 409; stale POST after settlement → 409;
- deny → 200, rows+folders snapshot byte-identical before/after, target row stayed
  INBOX/unread;
- allow → 200, target row moved to Trash, snapshot changed; both turns completed to the
  stream `done` event.

#### Criteria matrix

| Spec criterion | Met? | Evidence |
| --- | --- | --- |
| WI2: INBOX→Archive re-sync — `targetsFor` = Archive, `emails.folder` unchanged | ✅ | store.spec.ts:402-423 (passes on rerun) |
| WI2: backfill populates locations for a pre-existing row | ✅ (strictness: R3) | store.spec.ts:425-467 passes; cannot detect a missing backfill — see R3 |
| WI2: `imap-mirror.spec.ts` still passes with targets sourced from locations | ✅ | 12/12 on rerun; spec file unchanged in diff |
| R1: unannounced callId → 409, nothing stored | ✅ | approval-ledger.spec.ts (9/9) + live smoke 409 |
| R1: announced-but-not-yet-registered race covered | ✅ | approval-ledger.spec.ts early-decision test |
| R1: recycled id after answer must NOT auto-approve | ✅ | approval-ledger.spec.ts recycle test; announcement drops at settlement (`dropAnnounced`) |
| Reviewer verification: approval defaults are ON | ✅ | `GATED_ACTIONS = {delete, move}` (tools.ts), no config escape; smoke: scripted delete prompted |
| Reviewer verification: deny leaves the store byte-identical | ✅ | spine.spec.ts:563-619 (`actionCalls` 0, folder unchanged) + live smoke snapshot identical |
| Reviewer verification: no new model→Store path | ✅ | diff adds no Store imports to model-facing code; agent-core unchanged |
| Live smoke: end-to-end approve/deny over the real server | ✅ | 14/14 checks (scratch data dir, port 18791) |
