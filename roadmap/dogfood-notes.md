# Dogfood notes — Milestone D

Dated, terse entries from running MailMinder daily on the maintainer's real
mailbox (desktop deployment first, an isolated host later; per
[milestone-dogfood.md](milestone-dogfood.md)).
Each entry tags the phase it informs: `[P1]`–`[P5]`, `[D]`, or `[new]`.

What belongs here:

- what was asked of the agent, and what it did well or needed manual cleanup for
- which real emails the category taxonomy (and later the extraction schema)
  mishandled
- every approval prompt that felt wrong — too naggy or too silent
- sync/mirror surprises observed from a second mail client
- anything that changes a spec, a priority, or the roadmap itself

Phase 2's implementing agent **must** read and reconcile this file against the
extraction schema before implementation starts (milestone-dogfood.md WI4).

## Entries

### 2026-09-02 — agent-side session (MailMinder repo demo mailbox — no real IMAP; exercises the Phase 1 MCP surface as a real client)

Ran as the MCP client itself (SDK Client spawning the `mailminder-mcp` stdio bin)
through nine realistic agent flows against the auto-seeded 18-message mailbox.
Provenance matters: demo data, single session — so `[P2]` items below are
taxonomy *candidates* to re-check against real RFQ/PO mail, not findings.

- `[P1]` Tool ergonomics held up in a real loop: every flow completed without
  REST knowledge. The enum validation errors are the standout — a bad
  `category` or `action` comes back listing **all valid options inline**
  (`expected one of "personal"|"work"|… at category`), so a client
  self-corrects in one turn without re-reading schemas.
- `[P1]` `save_email_summary` → re-`read_email` surfaced the saved summary near
  the **top** of the output (before the body) and list rows gained a
  `[summarized]` flag — both good; summary-first is the right order for agents.
- `[P1]` Failure-surface split is deliberate and mostly right: `sync_mailbox`
  without IMAP → error result carrying the server's message; unknown id →
  plain `Message not found.` (an expected state, not an error); partial batch →
  `Applied 1 action(s); 1 failed: <id>: message not found` inline. No trap doors.
- `[P1]` **Archive/delete silently mark read** (`store.ts` sets `unread = 0` in
  both actions — deliberate, verified in code). The MCP tool description doesn't
  say it; observed live: explicitly re-unread a message, archived it, unread
  flag gone. Either document it in `apply_email_actions`' description or make
  archive preserve unread. (Candidate small fix, noted not done here.)
- `[P1]` A client can't discover it is talking to a READONLY server: tools are
  absent (correct behavior), so the first mutation fails with
  `Tool set_email_category not found`. `mail_overview` could carry a
  `readonly` flag so the agent adapts its plan instead of tripping. `[new]`
- `[P1]` List rendering costs ~256 B/message (200-char snippet cap, ISO
  timestamps with milliseconds). 18 messages ≈ 4.6 KB; extrapolating a real
  100-message `limit=100` page ≈ 25 KB ≈ 6–7k tokens for one call. Bounded and
  parseable, but the timestamp could lose the milliseconds and the default
  `limit=25` is doing real work — keep it.
- `[P2]` Taxonomy gaps seen in demo data (proxy evidence only): a **security
  sign-in alert** and a **municipal parking fine** have no home (`other` is
  where they park). Real inboxes will have far more of both — the Phase 2
  extraction schema should consider a `notifications`/`security` bucket or
  explicit `other` semantics, and reconcile `receipts` vs `finance` (a Whole
  Foods order receipt vs a CloudHost renewal read as two different intents:
  proof-of-purchase vs recurring cost).
- `[D]` Agent-behavior finding worth remembering: given list rows only, I
  bulk-categorized two messages **by id without reading them** and got both
  wrong (a receipt filed `finance`, a social notification filed `work`) —
  corrected after reading. Agents will classify from snippets; snippets rarely
  carry class evidence. Either the taxonomy pass should be a read-first flow
  (docs/examples should say so), or `set_email_category` should refuse batches
  whose ids were never read in the session (probably too strict — noting the
  failure mode instead).
- `[D]` What worked with zero cleanup: overview → unread triage → read →
  summarize → bulk archive → verify in Archive → stats, all through the stdio
  bin; READONLY mode removes exactly the four mutating tools live; mixed
  batches report per-id failures. No manual cleanup needed anywhere in the
  happy paths.
