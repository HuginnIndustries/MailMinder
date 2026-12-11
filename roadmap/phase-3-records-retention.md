# Phase 3 — Records retention & e-discovery lite

Make the local mirror a defensible archive: original message preservation, retention
policies, legal holds that actually block deletion, exports a lawyer can hand over, and
an audit trail of every state change. Target buyer: small law firms, clinics, advisors —
teams that are *required* to archive mail and don't trust cloud tools with it.

Read the **Global guardrails** in `ROADMAP.md`. Requires Phase 0 (hold-aware deletes
build on the approval/action path) — Phases 1–2 recommended but not required.
Branch: `phase-3-records`.

## The architectural gap this phase must close first

**MailMinder currently discards the original message.** `storeMessage`
(`packages/server/src/imap.ts`) parses the RFC822 source with mailparser and stores only
derived fields. An archive that can't produce the original EML is not an archive.
Item 1 is therefore the foundation; do it first and alone in its own commit.

## Work items

### 1. Raw message preservation

- New setting `archive_raw: 'on' | 'off'` (default `off` — personal users shouldn't pay
  the disk cost silently; the compliance UI turns it on).
- When on, sync writes the raw source to
  `<dataDir>/raw/<id[0..1]>/<id>.eml` (two-char fan-out dir; `id` is the store id) and
  records `raw_path` + `raw_sha256` (hex) + `raw_size` on the email row (new nullable
  columns; `ALTER TABLE` guarded by a column-existence check, matching however the
  schema is versioned today — if there is no versioning yet, add a tiny
  `schema_version` settings key and a linear migration list in `store.ts`).
- Hash with `node:crypto` at write time. Never rewrite an existing raw file: if the path
  exists with a different hash, keep the old file and record the conflict in the sync
  result (`rawConflicts` counter) — originals are immutable.
- `GET /api/mailbox/:id/raw` streams the EML (Content-Type `message/rfc822`,
  Content-Disposition attachment). 404 when absent.
- **Local-delete interaction:** soft delete (folder → Trash) keeps the raw file.
  Nothing in this phase adds hard deletion; raw files are removed only by retention
  enforcement (item 2) on emails that are not on hold.

### 2. Retention policies

- Table `retention_policies` (`id` PK, `name`, `folder` nullable = all, `category`
  nullable = all, `keep_days` INTEGER > 0, `action` CHECK IN ('trash','purge'),
  `enabled` 0/1, `created_at`).
- Enforcement is **explicit, not a background daemon** (fits the current event-driven
  server): `POST /api/retention/run` evaluates policies and returns a dry-run report
  `{ policy, matched, held, acted }[]`; body `{ apply: true }` actually applies. The
  settings UI shows the dry run and requires a second click to apply.
- `purge` = delete the row (cascades summaries/extractions) **and** its raw file;
  `trash` = the existing soft delete. Either way: skip any email on legal hold
  (item 3) and count it in `held`.
- Every applied run writes audit entries (item 4).

### 3. Legal holds

- Tables `holds` (`id` PK, `name`, `reason`, `created_at`, `released_at` nullable) and
  `hold_members` (`hold_id`, `email_id`, PK both, FK CASCADE on hold delete only —
  emails on an active hold must be undeletable, so:)
- **Enforcement in `Store.applyActions`:** `delete` on an email with an active
  (unreleased) hold returns `{ applied: false, error: 'on legal hold: <name>' }`.
  Retention enforcement skips held mail (item 2). This is the one place a hold is
  enforced — do it in the store so *every* caller (UI, agent, MCP, retention) inherits it.
- Routes: `GET/POST /api/holds`, `POST /api/holds/:id/release`,
  `PUT /api/holds/:id/members { ids }` (add), `DELETE /api/holds/:id/members` (remove).
  Adding members accepts a search query alternative: `{ query }` adds all current
  matches (this is how "hold everything about Henderson" works).
- Agent/MCP get **no hold-management tools** — holds are a human legal act. The agent
  merely experiences denied deletes.

### 4. Audit log

- Table `audit_log` (`id` INTEGER PK AUTOINCREMENT, `at` TEXT, `actor` TEXT —
  `'ui' | 'agent' | 'mcp' | 'retention'`, `action` TEXT, `email_id` nullable,
  `detail_json`). Append-only: no update/delete methods on the store, period.
- Written from the store's mutating methods (`applyActions`, `setCategory`,
  `saveSummaries`, `saveExtraction`, retention run, hold create/release/membership).
  Actor is threaded from the caller: the HTTP layer stamps `ui`/`mcp` (MCP requests
  send header `X-MailMinder-Client: mcp` from Phase 1's client — add it there),
  the agent backend stamps `agent`.
- `GET /api/audit?emailId=&actor=&limit=&offset=` → `{ items, total }`.
- Message page shows the per-email trail; a settings-area page shows the global tail.

### 5. Export

- `POST /api/export { query?, folder?, category?, holdId?, format: 'zip' }` streams a
  zip (use `archiver` or Node's built-in zlib + a minimal zip writer — prefer the
  dependency; it's a server-only package) containing:
  - `messages/<id>.eml` for every match that has a raw file,
  - `messages/<id>.txt` (headers + bodyText) fallback for those that don't,
  - `index.csv` — id, messageId, date, from, to, subject, folder, category, sha256,
  - `manifest.json` — export criteria, counts, generated-at, MailMinder version.
- Export writes an audit entry with the criteria and count.
- UI: an Export card in the compliance settings area (criteria form → download).

### 6. UI & docs

- New settings tab or `/app/compliance` page (opt-in toggle like Phase 2):
  raw-archive toggle + disk usage, retention policy CRUD with dry-run flow, holds CRUD
  with member search, export card, global audit tail.
- README "Compliance" section: what is and isn't promised (this is retention tooling,
  not a certified WORM store — say so honestly). Architecture doc: new tables, the
  hold-enforcement point, the immutability rule for raw files.

## Testing requirements

- Raw: round-trip write/hash/serve; conflict counter on differing re-write attempt.
- Retention: dry-run vs apply parity; held mail skipped; purge removes row + raw file;
  trash path reuses soft delete.
- Holds: delete denied through store, agent tool, and HTTP route (three tests, same
  seed); release re-enables deletion.
- Audit: every mutating path writes exactly one entry (assert counts); no store method
  can modify existing entries (grep-level check: no UPDATE/DELETE on audit_log).
- Export: zip contains expected members; index.csv row count matches; criteria in
  manifest.

## Done when

- All tests green; typecheck green; live smoke: enable raw archive, sync (or seed),
  create a hold from a search, verify agent-driven delete is refused with the hold name,
  run a retention dry-run, export a zip and open it.

## Reviewer verification (in addition to REVIEW-PROTOCOL.md)

- Attempt hold bypass through every mutation surface (UI route, agent tool via spine
  test, MCP path, retention apply). All four must refuse.
- Verify audit rows cannot be altered via any exported store method.
- Verify purge is the *only* code path that unlinks raw files, and it checks holds first.
- Check the export handles 0-match criteria gracefully (empty zip with manifest, not 500).
