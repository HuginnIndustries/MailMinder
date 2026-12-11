# MailMinder Roadmap

Ordered by impact per unit of effort. Each phase has an implementation spec in
`roadmap/` with enough detail for an implementing agent to execute it, and every
completed phase is audited by a review agent following
[`roadmap/REVIEW-PROTOCOL.md`](roadmap/REVIEW-PROTOCOL.md) before the next phase starts.

## Order and rationale

| # | Phase | Spec | Why this order |
| --- | --- | --- | --- |
| 0 | Hardening & approval flow | [phase-0-hardening.md](roadmap/phase-0-hardening.md) | Prerequisite. Fixes the three follow-ups from CODE_REVIEW.md and wires the vendored user-approval flow — Phases 1 and 4 expose destructive actions to new surfaces and must not ship without it. |
| 0.5 | CI gates | [phase-0.5-ci.md](roadmap/phase-0.5-ci.md) | Cheap and compounding: typecheck + tests + build on every PR, machine-enforced before the review agent spends a token. A floor under the review protocol, not a replacement for it. |
| D | Dogfood: desktop → isolated host (milestone) | [milestone-dogfood.md](roadmap/milestone-dogfood.md) | Not a phase — deploy against the maintainer's real mailbox as soon as Phase 0 merges; runs in parallel with Phases 1–2. Stage 1 on a desktop, stage 2 on a separate, rebuildable host. Its `dogfood-notes.md` is a required input to Phase 2's extraction schema and a live test of the approval flow. |
| 1 | MCP server | [phase-1-mcp-server.md](roadmap/phase-1-mcp-server.md) | Biggest leverage per week of work. Turns MailMinder from "an app with a chat UI" into the local mail backend for every MCP-capable agent (Claude Code, Claude Desktop, etc.). Thin client over the existing API — small, contained, high surface area. |
| 2 | Manufacturing front office | [phase-2-manufacturing.md](roadmap/phase-2-manufacturing.md) | A concrete vertical the maintainer knows well. RFQ/PO/invoice extraction turns MailMinder into quote-desk software for job shops. Builds only on existing agent/tool machinery. |
| 3 | Records retention & e-discovery lite | [phase-3-records-retention.md](roadmap/phase-3-records-retention.md) | Extends MailMinder to compliance-driven use. Needs raw EML storage, retention policies, legal holds, exports, audit log. Depends on Phase 0's hold-aware delete semantics. |
| 4 | Team inbox | [phase-4-team-inbox.md](roadmap/phase-4-team-inbox.md) | Biggest scope: multi-user auth, assignment/status, AI-drafted replies, SMTP send. Every send/delete rides the Phase 0 approval flow. Do not start before Phase 0 and ideally Phase 3's audit log. |
| 5 | Privacy appliance packaging | [phase-5-appliance.md](roadmap/phase-5-appliance.md) | Distribution, not product. Docker/compose + home-lab app stores. Best done last, when the surface being packaged has stabilized. |

## Process per phase

1. Implementing agent reads the phase spec **and this file's global guardrails**, then
   implements on a branch `phase-N-<slug>`, committing in reviewable chunks.
2. Agent updates the **Status** table below and checks off the spec's work items.
3. Review agent audits the diff per `roadmap/REVIEW-PROTOCOL.md`, appends its verdict and
   findings to a `## Review log` section at the bottom of the phase spec.
4. Implementing agent fixes findings; review agent re-verifies. Merge only on a
   **PASS** verdict. Then the next phase may begin. From Phase 0.5 onward a
   PASS also requires green checks (`gates` + `build` from
   `.github/workflows/ci.yml`) on the PR head, verified with `gh pr checks`
   by whoever merges — this gate is **procedural, not mechanical**: branch
   protection is unavailable on this private repo's free plan (Phase 0.5 work
   item 3 as amended). Never merge without running `gh pr checks` yourself.

## Status

| Phase | State | Branch | Review verdict |
| --- | --- | --- | --- |
| 0 | merged to main (`1fbf9be`, 2026-08-30) | — (merged) | PASS (2026-08-30, `79a5e6c`) — WI1+WI3 (`f17bcc7`) + WI2+R1 (`8086be4`, `cad975a`, `0bafa49`); 1 LOW follow-up (R3 — fixed on `phase-0.5-ci`) |
| 0.5 | merged to main (`538ed5e`, 2026-08-31, PR #1) | — (merged) | PASS (2026-08-30 re-review, `4cb2701`) — R1 fixed and verified; gates 80/80 on own rerun, CI green on head; `gh pr checks` green at merge (procedural gate) |
| D | MailMinder-side prep merged to main (2026-09-01); deployment + two-week dogfood open on the human side | — (merged) | PASS on re-review (2026-09-01) — three findings (one HIGH, two LOW) fixed before merge; gates 133/133 on reviewer reruns, CI green at merge |
| 1 | merged to main (`1dcd74b`, 2026-09-01, PR #2) | — (merged) | PASS (2026-08-31, `7a9e70a`) — gates 117/117 on own rerun + live inspector smoke; 0 findings (merged pre-review — sequencing noted in the spec review log) |
| 2 | blocked on 1; must reconcile dogfood-notes.md | — | — |
| 3 | blocked on 2 | — | — |
| 4 | blocked on 0, 3 | — | — |
| 5 | blocked on 4 | — | — |

## Global guardrails (every phase, every agent)

- **Never edit** `use_for_agent_core/**` (pristine upstream) or `packages/harness/**`
  (vendored — changes go upstream or through `scripts/vendor-harness.mjs`).
- **Never render email HTML** anywhere in the web app. All untrusted content (bodies,
  subjects, senders, AI output, extraction fields) renders as text nodes. No
  `dangerouslySetInnerHTML`, no `srcDoc`, no sandboxed iframes "just this once".
- **The agent's world is the tool surface.** Model-facing tools call `MailBackend` only —
  never the Store, the database, the filesystem, or the network directly.
- **Local store is the source of truth; IMAP is a mirror.** Mirror operations stay
  best-effort and must never fail a local operation.
- **Secrets discipline:** anything secret-shaped (passwords, keys, tokens) is masked with
  `SETTINGS_SECRET_MASK` on read and sentinel-ignored on write, exactly like
  `imap_pass` / `llm_api_key` today.
- `pnpm typecheck` and `pnpm test` must be green after every commit. New behavior gets
  tests in the same commit that introduces it. Never weaken a test to make code pass;
  if a test encodes a bug, fix both and say so in the commit message.
- Update `README.md` and `docs/architecture.md` in the same phase that changes documented
  behavior. Docs that lie are review findings.
- Keep the existing code style: JSDoc module headers, prepared statements, zod at the
  HTTP boundary, shared contracts in `packages/shared`.
