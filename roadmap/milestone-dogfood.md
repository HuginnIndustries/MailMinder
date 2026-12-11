# Milestone D — Dogfood deployment (desktop first, isolated host later)

Not a phase: no product code changes. This milestone puts MailMinder into daily
use against a real mailbox, because nothing reprioritizes a roadmap like the
maintainer's own inbox. Its usage notes are a required input to Phase 2 (do the
extraction fields match real RFQs?) and a live pressure test of Phase 0's
approval flow.

**Prerequisite:** Phase 0 merged (approval gating protects the real mailbox).
Phase 0.5 (CI) recommended first. Runs in parallel with Phases 1–2 thereafter.

## Stage 1 — a desktop

A single-user deployment on a personal desktop — the same shape as an
ordinary end-user install.

```
desktop ── MailMinder server (127.0.0.1:8787) + web (127.0.0.1:3000)
   │  IMAP (real account, direct)
   └─ LLM ─▶ your model endpoint, e.g. an OpenAI-compatible proxy
             at http://<llm-host>:4000/v1, or the built-in llama.cpp runtime
```

- **Run** from a `main` checkout: `pnpm --filter @mailminder/server dev` +
  `pnpm --filter @mailminder/web dev` is fine for daily use; systemd **user**
  units (plus `loginctl enable-linger`) only if it should survive logout.
- **Binding stays loopback** (the defaults). No token, no firewall changes.
  Do not bind `0.0.0.0` from a desktop.
- **Data:** `MAILMINDER_DATA_DIR=~/.local/share/mailminder` — outside every
  git checkout, so repo operations never go near mail data.
- **LLM route** (Settings page): the base URL of your endpoint and a model
  alias. If the endpoint is a proxy that does not advertise context length
  (LiteLLM, for example), declare `llm_context_window` explicitly. Use a
  dedicated, least-privilege API key for MailMinder rather than a proxy's
  admin/master key.
- **IMAP onboarding, deliberately conservative:** real account, direct;
  `imap_folders = ["INBOX"]` only for the first weeks; default initial sync
  limit; approval mode stays ON; watch the first mirrored actions from a
  second mail client.
- **Backup ritual before first real sync, then weekly:** stop the server,
  `cp -a ~/.local/share/mailminder`, restart. A restore has to be *tested
  once* before this milestone counts as started in earnest.
- **Accepted, on the record:** stage 1 runs agent software that reads
  untrusted email (a prompt-injection surface) on a trusted machine.
  Tolerable temporarily because the approval gate is on, delete is soft, and
  the desktop already holds the same mailbox in an ordinary mail client — but
  it is the compromise stage 2 exists to remove, not a precedent.

## Stage 2 — an isolated host

MailMinder's better home is a separate, rebuildable host reserved for software
that consumes untrusted external text. Preconditions:

1. **Storage with snapshots and off-host replication** — the SQLite store is
   stateful; a rebuild must not lose categories, summaries, and sync cursors.
2. **Stable addressing** for the host (static IP or DHCP reservation).
3. **Mail mediation:** reach IMAP through a local bridge or proxy on another
   host so the real mailbox credentials never live on the isolated host.
4. **A per-deployment LLM key** — never an admin key on the untrusted host.
5. **An encryption-at-rest decision** — cached email content is the at-rest
   risk.

The migration itself is small by design: stop desktop services, copy the data
directory, start on the new host, re-enter secrets (they are mask-sentinel
protected and never leave the settings table).

## The feedback loop (the actual point)

- Keep `roadmap/dogfood-notes.md` in this repo: dated, terse entries — what
  was asked of the agent, what it did well, what required manual cleanup,
  which real emails the category taxonomy or (future) extraction schema
  mishandled, every approval prompt that felt wrong (too naggy or too silent).
- Each entry tags the phase it informs (`[P1]`…`[P5]`, `[new]`).
- Before Phase 2 implementation starts, its implementing agent must read
  dogfood-notes.md and reconcile the extraction schema against at least the
  real RFQ/PO patterns noted there.

## Done when (stage 1)

- Server + web running on the desktop against the real mailbox; sync works on
  demand; actions mirror correctly (spot-checked from a second mail client).
- One backup + restore cycle has been performed successfully, not just taken.
- Two weeks of real use are logged in dogfood-notes.md with at least one
  concrete roadmap adjustment (spec change, re-priority, or new finding)
  sourced from it.

Stage 2 gets its own done-when at migration time: services survive a host
reboot unattended, and replication is verified by restoring a snapshot, not
by taking one.

## Reviewer verification

This milestone is verified by the maintainer living with it, not by a review
agent. The only protocol requirement: the Phase 2 review must confirm
dogfood-notes.md existed and was reconciled against the extraction schema.
