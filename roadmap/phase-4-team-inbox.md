# Phase 4 — Team inbox: shared triage with approval-gated AI drafts

Five-person-company mode: `support@` / `sales@` in MailMinder with assignment, status,
AI-drafted replies that a human approves before anything is sent, and per-user
accountability in the audit log. This is the largest phase; it also introduces the
first *outbound* capability (SMTP), which is the highest-stakes change in the roadmap.

Read the **Global guardrails** in `ROADMAP.md`. Requires Phase 0 (approval flow) and
Phase 3 (audit log) merged. Branch: `phase-4-team-inbox`.

## Non-negotiable safety rules for this phase

1. **The agent never sends email.** It drafts. A named human approves and the *server*
   sends on approval. There is no tool that transmits.
2. **Drafts render as text** in the UI like all model output (guardrail). Sending uses
   `text/plain` bodies in v1 — no HTML composition.
3. Every send records: draft content hash, approver, timestamp, SMTP message-id —
   in the Phase 3 audit log.
4. Reply-only in v1: a draft must reference an existing inbound email (`in_reply_to`
   threading). No cold outbound composition.

## Work items

### 1. Users & auth (replaces the single shared token)

- Table `users` (`id` PK, `name`, `email`, `role` CHECK IN ('admin','member'),
  `token_hash` TEXT — SHA-256 of a generated token, `created_at`, `disabled` 0/1).
- Boot migration: when `MAILMINDER_TOKEN` is set and no users exist, create an `admin`
  user from it (hash it; keep env compatibility). When unset and no users exist,
  behavior is unchanged (open loopback, single-user mode — team features hidden).
- Auth middleware: constant-time compare against stored hashes (iterate users; count is
  tiny). Resolve `c.set('user', …)` for downstream handlers; audit actor becomes
  `user:<id>` instead of bare `ui`.
- Routes (admin-only): `GET/POST /api/users`, `POST /api/users/:id/disable`,
  `POST /api/users/:id/rotate-token` (returns the new token **once**, stores only the
  hash — the mask-sentinel discipline applies to any echo).
- Settings UI: Team card (admin sees user CRUD + one-time token display; member sees
  their own identity).

### 2. Assignment & triage status

- Email columns (guarded migration): `assignee_user_id` nullable FK,
  `triage_status` CHECK IN ('open','pending','closed') nullable —
  null = personal-mode mail with no team semantics; UI treats null as 'open' when team
  mode is on.
- Store methods + routes: `PATCH /api/mailbox/:id/assignment { assigneeUserId }`,
  `PATCH /api/mailbox/:id/triage { status }`; list options gain `assignee` and
  `triageStatus` filters (extend `MailListOptions` in shared, thread through store
  conditions exactly like `category`).
- Inbox UI: assignee avatar chip + status pill per row, filter dropdowns, bulk assign.
- Agent tools: extend `list_emails` with the two new optional filters. Add
  `set_triage` tool (assign/status — batched, non-destructive, **no approval needed**).

### 3. Drafts

- Table `drafts` (`id` PK, `email_id` FK — the inbound message being answered,
  `body_text`, `created_by` — `'agent' | 'user:<id>'`, `status` CHECK IN
  ('proposed','edited','approved','sent','discarded'), `approved_by` nullable,
  `sent_message_id` nullable, `created_at`, `updated_at`).
- Agent tool `draft_reply` (`emailId`, `bodyText` ≤ 10 000 chars): stores a
  `proposed` draft, returns a receipt. The tool description states the draft will not be
  sent without human approval. **No approval gate on drafting** — drafting is safe;
  sending is gated.
- Routes: `GET /api/drafts?status=`, `PUT /api/drafts/:id` (edit body → status
  `edited`), `POST /api/drafts/:id/discard`.
- UI: draft panel on the message page (view/edit) + a Drafts queue view
  (`/app/drafts` or a tab on the inbox) showing proposed drafts oldest-first.

### 4. SMTP send, behind human approval

- Settings keys `smtp_host`, `smtp_port`, `smtp_tls` ('implicit'|'starttls'|'none'),
  `smtp_user`, `smtp_pass` (**mask-sentinel discipline**), `smtp_from`
  (display From address). Dependency: `nodemailer` (server package only).
- `POST /api/drafts/:id/send` — requires an authenticated user; only `proposed`/
  `edited` drafts; builds a reply MIME (To = original sender, Subject = `Re: …`,
  `In-Reply-To`/`References` from the original messageId, text/plain body), sends via
  nodemailer, then: draft → `sent` with `approved_by` + returned message-id; the sent
  message is upserted into the local store in a `Sent` folder (so threads read
  complete); audit entry per rule 3. SMTP failure → 502 with the transport error;
  draft stays approvable.
- A confirm dialog in the UI shows the *exact* final text and recipient before the send
  call (the human approval moment). In multi-user mode, optionally require
  approver ≠ draft author when `settings.four_eyes = 'on'` (default off).

### 5. Docs

- README: Team mode section (users, tokens, assignment, drafts, the it-never-sends-
  without-a-human rule, SMTP config). Architecture: new tables, the send path diagram,
  where auth changed. Update the security-posture list: per-user tokens, audit actors.

## Testing requirements

- Auth: legacy env-token still works pre-migration; user tokens authenticate; disabled
  user 401s; rotate invalidates the old token; non-admin blocked from user CRUD.
- Assignment/status: filters compose with existing ones (folder+assignee+query test).
- Drafts: agent tool creates `proposed`; edit → `edited`; discard is terminal;
  send transitions verified with nodemailer mocked (assert envelope: to, in-reply-to,
  plain text); failed send leaves status intact; audit entry contents asserted.
- Spine test: a turn that produces `draft_reply` stores a draft and sends nothing
  (assert the nodemailer mock was never called from any agent path — there must be no
  reachable send from the spine at all, by construction).

## Done when

- All tests green; typecheck green.
- Live smoke: create user, assign an email, ask the agent to draft a reply, edit it,
  send through a local SMTP catcher (e.g. `npx maildev` or a nodemailer stream
  transport in dev), see it in the Sent folder + audit log.

## Reviewer verification (in addition to REVIEW-PROTOCOL.md)

- Prove the agent cannot send: enumerate registered tools, confirm no transport
  dependency is importable from `packages/agent-core`, and check the spine test above.
- Token hygiene: grep for any route echoing a raw token outside the one-time rotate
  response; verify hashes at rest.
- Try a draft-send against a hold-flagged or trashed original — define and test the
  behavior (send should still work; drafts reference content, not state — but verify it
  was *decided*, not accidental).
- Confirm `smtp_pass` follows the mask-sentinel contract in GET/PUT settings.
