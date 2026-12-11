# Contributing

Thanks for contributing to MailMinder! This guide keeps changes fast to review and safe to run.

## Repo etiquette

- Branch from `main` and open a PR back to `main`.
- Use one of these prefixes for your branch:
  - `feat/…` — new feature (endpoint, tool, UI view, …)
  - `fix/…` — bug fix
  - `docs/…` — README or `docs/` changes only
  - `chore/…` — dependency bumps, config, refactor with no visible change
  - `content/…` — copy edits to the landing page (no new sections)
- Keep PRs focused. A PR that adds an endpoint **and** rebrands the nav is two PRs.
- One commit per logical change is fine; avoid drive-by edits to unrelated files.

## Before you push

```sh
pnpm install        # lockfile current, native modules built
pnpm lint           # ESLint must exit 0 (warnings allowed)
pnpm typecheck      # per-package tsc --noEmit must be green
pnpm test           # vitest suites must be green
pnpm build          # web production build must succeed
```

Do not rely on `next.config.mjs`' `eslint.ignoreDuringBuilds` to hide type errors — fix them.

## What to edit where

| You want to… | Edit |
| --- | --- |
| Change API endpoints or behavior | `packages/server/src/` (+ tests in `tests/`) |
| Change a wire shape / contract | `packages/shared/src/` first, then all consumers (server, agent-core, web) |
| Add/modify an agent tool | `packages/agent-core/src/tools.ts` (+ `MailBackend` if a new capability is needed) |
| Change the agent's behavior/voice | `packages/agent-core/src/persona.ts` |
| Change IMAP sync or mirroring | `packages/server/src/imap.ts` |
| Change persistence | `packages/server/src/store.ts` (+ `tests/store.spec.ts`) |
| Change the product app UI | `apps/web/app/app/` |
| Change landing-page copy | `apps/web/app/page.tsx` |
| Re-sync the vendored harness | `node scripts/vendor-harness.mjs --force && pnpm install` (then record any new patch in `LOCAL_PATCHES` + `packages/harness/NOTICE.md`) |

## Hard rules

1. **Never modify `use_for_agent_core/`** — the optional, gitignored upstream reference checkout.
2. **Never run `tsc -b` across the vendored tree** — typecheck per app package.
3. Contracts live in `packages/shared`; keep server, agent-core, and web in lockstep when they change.
4. App packages must declare every vendored package they import directly as a `workspace:*` dependency.
5. The web app must never render email `bodyHtml` — plain text only.

## Commit messages

Conventional Commits are appreciated but not enforced:

```
feat(server): add batch move action
fix(web): prevent double-submit on agent send
docs(readme): clarify self-hosted deploy
content(faq): answer the Ollama question
chore(deps): bump hono to 4.x
```

Keep the first line ≤ 72 chars; add a body for anything non-obvious.

## Pull request description

Include:

- **What** changed and **why**.
- A before/after screenshot for any visible change (light + dark).
- Which packages are affected.
- Whether a contract (`packages/shared`) changed, and that all consumers were updated.
- Any follow-up TODOs that belong in `docs/development.md` "Known caveats".

## Review criteria

Reviewers will check:

1. `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build` are all green.
2. The change is responsive (mobile, tablet, desktop) and correct in light + dark themes.
3. API changes have matching contract updates in `packages/shared` and tests.
4. Agent changes keep the tool surface minimal and the store authoritative (no direct DB access from tools).
5. No new placeholder links (`href="#"`) unless genuinely TBD and noted in the PR.
6. Accessibility: discernible labels, decorative icons `aria-hidden`, WCAG AA contrast.

## Reporting issues

Open a GitHub Issue with:

- The affected package and endpoint/URL or view.
- Node + OS, and whether Ollama/IMAP are configured.
- Steps to reproduce.
- Expected vs. actual (with the relevant API response or SSE frames for agent issues).
- A screenshot if visual.

## License

By contributing you agree your changes are licensed under Apache-2.0, same as the rest of the repo.
The vendored harness remains MIT-licensed; record any local patches in `packages/harness/NOTICE.md`.
