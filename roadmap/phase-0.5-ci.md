# Phase 0.5 — CI gates

Small, standalone phase: put the roadmap's quality gates (`pnpm typecheck`,
`pnpm test`) into GitHub Actions so they run on every PR and push to `main`
mechanically, instead of only when an agent remembers. This hardens the whole
implement→review loop: a red gate blocks merge before the review agent spends
a single token.

Read the **Global guardrails** in `ROADMAP.md`. Requires Phase 0 merged.
Branch: `phase-0.5-ci`.

## Scope decision

CI is a **floor, not a replacement** for the review protocol. The reviewer
still reruns gates locally (REVIEW-PROTOCOL.md step 2) — its value is
independence from whatever environment produced the green claim. CI's value is
that a broken gate can never sit unnoticed on a branch between reviews.

## Work items

### 1. `.github/workflows/ci.yml`

- Triggers: `pull_request`, and `push` to `main`.
- One required job (`gates`), `ubuntu-latest`:
  1. checkout
  2. Node 22 via `actions/setup-node` + `corepack enable` (the repo pins
     `packageManager: pnpm@9.x` — let corepack honor it; do not hardcode a
     second pnpm version in the workflow)
  3. pnpm store caching (`actions/setup-node`'s `cache: pnpm` or
     `pnpm/action-setup` — pick one, not both)
  4. `pnpm install --frozen-lockfile` (compiles `better-sqlite3`;
     ubuntu-latest has the toolchain)
  5. `pnpm typecheck`
  6. `pnpm test`
- A second job (`build`): `pnpm build` (the Next.js production build). Also
  required — build breaks are cheap to catch here and expensive to catch in
  Phase 5.
- `concurrency` group keyed on the ref with `cancel-in-progress: true` so
  force-pushed agent branches don't stack queued runs.
- No secrets, no network beyond the registry: the test suites are mock-based
  and must stay that way (a test that needs a live LLM or IMAP server is a
  review finding).

### 2. Prove the check can fail

Per the measurement rule "a check that cannot fail is not a check": on the
phase branch, add a commit with a deliberately failing test, observe the
workflow go red on the PR, then revert that commit. Link both runs (red and
green) in the PR description. This is a required work item, not a nicety.

### 3. Merge gate (amended 2026-08-30)

~~Branch protection requiring the checks~~ — **not available**: GitHub does not
offer branch protection on private repos on the free plan, and this repo is
private for now. The gate is therefore **procedural** until that changes:

- No PR merges unless `gh pr checks <pr>` reports every check green. This is
  binding on every agent that merges; it joins REVIEW-PROTOCOL.md's PASS
  requirements (the reviewer verifies check state as part of its audit, and
  any merge prompt must include it).
- Recorded trade-off: a human with push rights can still merge red — accepted
  on a repo whose merges are performed by agents following the protocol.
- When the repo goes public (it is Apache-2.0 and headed there) or moves to a
  paid plan, enable real branch protection requiring `gates` + `build` and
  delete this paragraph. Going public also lifts the private-repo Actions
  minutes cap.

### 4. Docs

- README: CI badge + one line in Development.
- ROADMAP.md process section: note that step 4's "merge only on PASS" now also
  implies green required checks.

## Done when

- The workflow runs green on the phase PR itself.
- The deliberate-failure commit produced a red run (linked in the PR), and the
  revert restored green.
- The procedural merge gate is written into this spec and REVIEW-PROTOCOL
  covers it (reviewer confirms `gh pr checks` green before any merge).
- Total `gates` job time under ~5 minutes with a warm cache (keep it fast
  enough that nobody is tempted to skip it).

## Reviewer verification (in addition to REVIEW-PROTOCOL.md)

- Confirm the workflow has no `continue-on-error`, no `|| true`, and no path
  filter that could skip the gates for code changes.
- Confirm the red-run evidence exists (the check *can* fail).
- Confirm no test was weakened to make CI pass on a clean runner (grep the
  diff for skipped/`.todo`'d tests).

## Review log

### Review 2026-08-30 — commit `2a72006` — VERDICT: FAIL

Gates: typecheck ok (4/4 packages), tests 80 passed / 0 failed, smoke ok (real
CI runs: red `33325388752` → green `33325518248` → current head `33327991386`).
`gh pr checks 1`: `gates` pass 55s, `build` pass 1m16s (head run `33327991386`).

#### Findings

**R1 (MEDIUM). ROADMAP process note, `ci.yml` header comment, and the PR body
still claim branch protection mechanically enforces the merge gate —
contradicting amended work item 3 (procedural gate; branch protection
unavailable on free private repos).**
- Evidence: `ROADMAP.md` process step 4 (from `7e1b093`): "From Phase 0.5
  onward a PASS also implies green required checks … — **branch protection on
  `main` enforces it mechanically** (Phase 0.5 work item 3)". Amended WI3
  (from `2a72006`): "~~Branch protection requiring the checks~~ — **not
  available**: GitHub does not offer branch protection on private repos on the
  free plan … The gate is therefore **procedural**". Same stale claim in
  `.github/workflows/ci.yml:6-7` ("Both jobs are the branch-protection required
  checks (repo settings, manual step for James)") and in the PR #1 body section
  "Remaining (manual, work item 3 — James)" ("Branch protection on `main`
  requiring the `gates` and `build` checks. The spec is done only when a PR
  with a red gate is actually unmergeable."). The amendment commit updated only
  the spec file.
- Why it matters: the ROADMAP process section is what every future phase reads
  first. An agent that believes the gate is mechanical may skip `gh pr checks`
  at merge time — the exact failure the procedural gate exists to prevent.
  Protocol class: doc/code contradiction; gate documented in the wrong layer.
- Fix: reword all three to describe the procedural gate — a PASS requires
  `gh pr checks <pr>` all green, enforced by every agent per REVIEW-PROTOCOL
  step 2; branch protection is unavailable on a free private repo (see WI3
  amendment) and becomes the real gate only when the repo goes public / paid.
  No workflow behavior changes; the README line "both are required checks on
  `main`" is acceptable as-is.
- Done when: no repo doc or the PR body claims branch protection enforces the
  merge gate while it is unavailable; ROADMAP step 4, the `ci.yml` header, and
  the PR body all describe the procedural `gh pr checks` gate.

#### Observations (non-blocking)

- The early red runs are the gate working as designed: first the stale
  lockfile (Phase 0's R1 `dsh-user-approval` wiring missing from the importers
  → `--frozen-lockfile` refused, fixed in `b4ff26d`), then the undeclared
  `@types/node` false-local-green (fixed in `b7b859c`). Both catches are
  genuine gate value, and both fixes are verified below.
- `b4ff26d` lockfile delta: +6 lines, importer specs only
  (`@deepseek-ai/dsh-user-approval: workspace:* → link:../harness/core/user-approval`
  in the agent-core and server importers). `b7b859c`: +6 lines, importer specs
  only (`@types/node ^22` → `22.20.1`, already in the store). No pre-existing
  dependency version changed anywhere in the branch's lockfile delta.
- `b7b859c` root cause confirmed on this machine: a stray
  `~/node_modules/@types/node` (in the home directory, above the repo) exists (the false-green source
  via tsc's upward type-root search). After the fix, `tsc --listFiles` in both
  packages resolves every `@types/node` file from the repo's own
  `node_modules/.pnpm/@types+node@22.20.1` store — zero files resolved
  outside the repo.
- R3 (Phase 0 follow-up) verified effective by local experiment: with
  `backfillLocations()` commented out in `packages/server/src/store.ts`,
  exactly the WI2 backfill test fails (1 failed | 59 passed) —
  `AssertionError: expected [] to deeply equal [{ email_id: 'old_1', … }]` at
  `store.spec.ts:472`, the new direct row assertion; the older `targetsFor`
  assertions still passed (the `emails` fallback masks a no-op backfill).
  Restored → 60/60 green.
- Warm-cache `gates` job: 54s (run `33325518248`), 55s (run `33327991386`) —
  well under the ~5-minute budget; `build` 73s / 76s.
- The corepack→`pnpm/action-setup` deviation is a spec-sanctioned option (WI1
  offers "setup-node's `cache: pnpm` **or** `pnpm/action-setup` — pick one"),
  honors the `packageManager: pnpm@9.15.9` pin (no hardcoded second version),
  and is proven by the green runs; the workflow comment's specific claim about
  the runner image is not independently verifiable from a dev machine.
- Red-run evidence (work item 2) verified from the run log, not just the
  claim: run `33325388752` failed with `gates` red / `build` green, and the
  sole test failure was the deliberate
  `ci-gate-verification.spec.ts > "fails on purpose to prove the gates job can
  block"` (`expected 1 to be 2`; 1 failed | 60 passed). The revert commit
  `6854eb2` restored the exact prior tree: `tree(6854eb2) == tree(b7b859c) ==
  747e62e…` (empty `git diff`).

#### Criteria matrix

| Spec criterion | Met? | Evidence |
| --- | --- | --- |
| WI1: triggers `pull_request` + `push` to `main` | ✅ | `ci.yml:14-17` |
| WI1: `gates` job (ubuntu-latest): checkout → Node 22 → pnpm → frozen install → typecheck → test | ✅ | `ci.yml:26-55`; pnpm via `packageManager` pin through `pnpm/action-setup` (spec-sanctioned option; deviation documented in workflow) |
| WI1: `build` job runs `pnpm build` | ✅ | `ci.yml:57-79` |
| WI1: `concurrency` keyed on ref, `cancel-in-progress: true` | ✅ | `ci.yml:21-23` |
| WI1: no secrets, no network beyond the registry | ✅ | no `secrets:`/env usage; suites mock-based (80/80 run offline locally) |
| WI2: deliberate-failure commit produced a red run | ✅ | run `33325388752` (head `2df154d`): `gates` failure / `build` success; log shows only the deliberate test failed |
| WI2: revert restored green (and the exact prior tree) | ✅ | run `33325518248` success; `git diff b7b859c 6854eb2` empty, identical tree hashes |
| WI2: both runs linked in the PR description | ✅ | PR #1 body, "Gate verification (work item 2)" section |
| WI3 (amended): procedural gate written into the spec | ✅ | spec WI3 "Merge gate (amended 2026-08-30)" |
| WI3 (amended): REVIEW-PROTOCOL covers it | ✅ | protocol step 2: record `gh pr checks <pr>`; "every check must be green before any merge" |
| WI3 (amended): reviewer confirms `gh pr checks` green | ✅ | `gh pr checks 1` → `gates` pass 55s, `build` pass 1m16s |
| WI4: README CI badge + Development line | ✅ | README badge (workflow exists → renders) + CI paragraph; storage table now lists `message_locations` |
| WI4: ROADMAP process note (PASS implies green checks) | ⚠️ | note exists but claims branch protection enforces it mechanically — contradicts amended WI3 → **R1 (MEDIUM)** |
| Done-when: workflow green on the phase PR itself | ✅ | run `33327991386` (head `2a72006`) success |
| Done-when: red run + revert restored green | ✅ | `33325388752` failure → `33325518248` success |
| Done-when: procedural gate in spec + protocol | ✅ | spec WI3 + protocol step 2 (see R1 for the stale sibling docs) |
| Done-when: `gates` job < ~5 min warm cache | ✅ | 54s / 55s measured from runs |
| RV: no `continue-on-error`, no `\|\| true`, no path filter | ✅ | grep: only hits are the workflow's own comment asserting their absence; no `paths:` filter (only the spec-required `push: branches: [main]`) |
| RV: red-run evidence exists | ✅ | run log quoted above |
| RV: no test weakened (no skip/`.todo`/`.only` in diff) | ✅ | grep over full branch diff: zero hits; the only test change is the purely additive R3 assertion |
| Extra: R3 fix actually makes the test fail without `backfillLocations()` | ✅ | local experiment: 1 failed \| 59 passed at `store.spec.ts:472`; restored → 60/60 |
| Extra: `@types/node` resolves from the repo's own store | ✅ | `tsc --listFiles` (agent-core, server): all files under `MailMinder/node_modules/.pnpm/@types+node@22.20.1`; 0 outside the repo |
| Extra: lockfile deltas are importer-spec-only | ✅ | `b4ff26d` +6, `b7b859c` +6; no pre-existing version lines touched |

### Re-review 2026-08-30 — commit `4cb2701` — VERDICT: PASS

Gates: typecheck ok (4/4 packages), tests 80 passed / 0 failed, smoke ok
(`gh pr checks 1` all green on head `4cb2701` — run `33330975067`: `gates`
53s, `build` 52s; recorded as the merge-gate state).

#### R1 fix verification (against R1's Done-when)

- `ROADMAP.md` process step 4 now reads: "PASS also requires green checks
  (`gates` + `build` …) on the PR head, verified with `gh pr checks` by
  whoever merges — this gate is **procedural, not mechanical**: branch
  protection is unavailable on this private repo's free plan (Phase 0.5 work
  item 3 as amended). Never merge without running `gh pr checks` yourself."
- `.github/workflows/ci.yml` header now reads: "Both checks must be green
  before any PR merges — enforced procedurally via `gh pr checks` by whoever
  merges, NOT by branch protection (unavailable on this private repo's free
  plan; see the phase spec work item 3 as amended)."
- PR #1 body: the "Remaining (manual, work item 3 — James)" section is
  replaced by "Merge gate (work item 3, as amended in `2a72006`)" —
  procedural gate, `gh pr checks` by whoever merges, real branch protection
  only when the repo goes public / paid.
- Repo-wide grep for `branch[- ]protection` (excluding `node_modules`): no
  remaining normative claim that branch protection enforces the gate.
  Remaining hits are only (a) the spec's own amended WI3 (correctly states
  unavailability + the future plan), (b) this review log quoting the stale
  wording as finding evidence, (c) the vendored pristine upstream tree
  (out of scope, never part of this diff), and (d) the Phase 0.5 status row
  in `ROADMAP.md`, updated by this entry.
- Done-when satisfied → **R1 closed**.

#### Steps re-run in full (re-review rule: steps 1–2 + 6, no partial pass)

- Step 1 (guardrail sweep): full diff `1fbf9be..4cb2701` — same nine files as
  the first review; the fix commit `4cb2701` touches only `ci.yml` (comment)
  and `ROADMAP.md` (process note) — no code; zero files under
  `use_for_agent_core/**` / `packages/harness/**`; no new
  `dangerouslySetInnerHTML`/`srcDoc` (pre-existing `chart.tsx` only);
  workflow hygiene re-grep clean (no `continue-on-error:`, no `|| true`, no
  `paths:`).
- Step 2 (gates, own rerun from clean install): `pnpm install
  --frozen-lockfile` ok; `pnpm typecheck` 4/4 (shared, web, agent-core,
  server); `pnpm test` 80/80 (shared 6, agent-core 14, server 60).
- Step 6 (live check): `gh pr checks 1` → `gates` pass 53s, `build` pass 52s
  on head `4cb2701` (run `33330975067`) — every check green, merge-gate
  criterion met.

#### Findings

(none — R1 closed, no new findings)
