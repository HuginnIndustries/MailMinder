# Phase 5 — Privacy appliance: packaging & distribution

No new product features. Package MailMinder so a home-lab or small-office user gets a
running instance in one command / one click: Docker image, compose stack with Ollama,
and manifests for the self-hosting app stores. "The mail brain for your NAS."

Read the **Global guardrails** in `ROADMAP.md`. Requires Phase 4 merged (package what's
stable). Branch: `phase-5-appliance`.

## Work items

### 1. Production server hardening for non-loopback binds

The appliance binds `0.0.0.0` inside a container. Before packaging:

- **Refuse to bind a non-loopback host without auth**: in `packages/server/src/index.ts`,
  if `config.host` is not loopback and no token/users are configured, exit with a clear
  error telling the operator to set `MAILMINDER_TOKEN`. A container default of
  open-on-LAN is not acceptable.
- First-boot convenience: `MAILMINDER_TOKEN=generate` writes a random token to
  `<dataDir>/token.txt` (0600) and logs where it is — app-store users need a
  no-config path that is still authed.
- Add `GET /api/health` exemption from auth (it already exists — verify) so container
  healthchecks work tokenless. Nothing else is exempt.

### 2. Docker image

`Dockerfile` at repo root, multi-stage:

- Stage 1 (build): `node:22-bookworm` (full image — `better-sqlite3` needs a toolchain),
  `corepack enable`, `pnpm install --frozen-lockfile`, `pnpm build`
  (web `next build` + server as it runs today — if the server currently runs via `tsx`,
  keep that in the runtime image rather than inventing a bundling step; `tsx` in
  production is acceptable for v1 and matches the README).
- Stage 2 (runtime): `node:22-bookworm-slim`, non-root user (`uid 1000 mailminder`),
  copy workspace with production deps (`pnpm deploy` per package or prune — verify the
  native module survives the copy), `VOLUME /data`, `ENV MAILMINDER_DATA_DIR=/data
  MAILMINDER_HOST=0.0.0.0`, `EXPOSE 8787 3000`, healthcheck hitting `/api/health`.
- One image runs both processes via a tiny supervisor script (`node scripts/start.mjs`
  spawning server + `next start`, forwarding SIGTERM to both) — two containers is
  cleaner but one image is what app stores want. Web proxies `/api` to
  `127.0.0.1:8787` internally (existing rewrite honors `MAILMINDER_API_URL`).
- `.dockerignore`: `node_modules`, `.next`, `data`, `use_for_agent_core`, `.git`.

### 3. Compose stack

`docker-compose.yml` at repo root:

- `mailminder` service (built or `ghcr.io/huginnindustries/mailminder:latest`),
  volume `mailminder-data:/data`, ports `3000` (+`8787` commented out — the UI proxy is
  the supported path), env for token + LLM base URL.
- `ollama` service (`ollama/ollama`), volume for models, and a documented
  `MAILMINDER_LLM_BASE_URL=http://ollama:11434/v1`. GPU stanza included but commented,
  with a note for NVIDIA container toolkit.
- A `docs/self-hosting.md` walkthrough: compose up, pull a model
  (`docker compose exec ollama ollama pull llama3.1`), first-boot token retrieval,
  configuring IMAP, backup guidance (stop container → copy `/data` → start; SQLite +
  raw files + session logs all live there — say this explicitly).

### 4. CI publish

`.github/workflows/release.yml`: on tag `v*` — pnpm install, typecheck, test, build the
image for `linux/amd64` + `linux/arm64` (buildx QEMU; arm64 matters: NAS boxes and Pis),
push to GHCR with `latest` + version tags. Native-module note: better-sqlite3 must
compile per-arch in the build stage — no prebuilt copying across arches.

### 5. App-store manifests

- `deploy/umbrel/` — `umbrel-app.yml` per the current Umbrel community app spec
  (id `huginn-mailminder`, port 3000, data dir mapping, description from the README
  pitch). Verify the schema against the umbrel-apps repo docs at implementation time.
- `deploy/synology/` — not a full SPK in v1: a README documenting the compose file via
  Container Manager (project import), with screenshots deferred.
- `deploy/truenas/` — likewise a documented compose/YAML for TrueNAS SCALE custom apps.
- Keep manifests thin; the image is the product. Each manifest directory gets a
  `README.md` stating which upstream spec version it was written against.

### 6. Docs

- README: "Run with Docker" quick start near the top (it will become the most-used
  install path), linking `docs/self-hosting.md`.
- Architecture doc: deployment diagram (container, volume, Ollama sidecar, ports).

## Testing requirements

CI-executable checks (no Docker-in-vitest acrobatics — a `scripts/smoke-docker.sh` run
in the release workflow is fine):

- Image builds on amd64; container starts with a tmp volume; `/api/health` passes;
  unauthenticated `/api/overview` is 401 when a token is set; UI serves on 3000; SIGTERM
  stops both processes within 10 s (clean shutdown path already exists — verify it runs).
- Non-loopback-without-auth refusal has a unit test in `packages/server`
  (`loadConfig`/boot guard level, no Docker needed).
- `docker compose config` validates in CI.

## Done when

- `docker compose up` from a clean checkout on a machine with nothing but Docker yields
  a working MailMinder (with the Ollama sidecar) following `docs/self-hosting.md`
  verbatim.
- GHCR image published for both arches by the tag workflow.
- Boot-guard unit test green; smoke script green in CI.

## Reviewer verification (in addition to REVIEW-PROTOCOL.md)

- Run the compose walkthrough literally, as written, on a clean environment.
- Verify the container runs non-root and `/data` survives container recreation.
- Verify the no-auth-on-LAN refusal by attempting exactly that misconfiguration.
- Check image size sanity (slim runtime, no build toolchain, no `use_for_agent_core`)
  and that no secrets (token.txt) end up in image layers.
