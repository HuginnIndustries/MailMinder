# Vendored code: DeepSeek Harness

The packages under this directory are vendored source from the
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) agent
harness monorepo (MIT licensed; packages published on npm under
[`@deepseek-ai/dsh-*`](https://www.npmjs.com/search?q=%40deepseek-ai%2Fdsh)),
copied into MailMinder so the product can ship a self-contained agent core.

- **Upstream source:** https://github.com/deepseek-ai/deepseek-harness, taken
  from the `deepseek-harness-master` distribution archive. Maintainers re-sync
  from a local checkout at `use_for_agent_core/deepseek-harness-master/`; that
  directory is gitignored and is **not** part of this repository.
- **Package versions:** `0.1.2-alpha.1` for the `@deepseek-ai/dsh-*` packages
  (as published in the harness monorepo). The harness's own vendored copies of
  `cordis` `4.0.1`, `cosmokit` `1.8.2`, and `schemastery` `3.18.1` are carried
  over as `@deepseek-ai/cordis`, `@deepseek-ai/cosmokit`, and
  `@deepseek-ai/schemastery`.
- **License:** MIT. The full license texts and copyright notices are in this
  directory and apply to every vendored file:
  - [`LICENSE-DeepSeek`](./LICENSE-DeepSeek) — Copyright (c) 2026 DeepSeek.
    Covers all `@deepseek-ai/dsh-*` packages and
    `packages/agent-core/src/llm/sse.ts` (copied from `dsh-llm-deepseek`).
  - [`LICENSE-cordis`](./LICENSE-cordis) — Copyright (c) 2021-present Shigma.
    Covers `core/cordis`, `core/cosmokit`, and `core/schemastery`.

MailMinder's own code is licensed under Apache-2.0 (see the repository root
`LICENSE`); the vendored code keeps its MIT license.

## What was changed during vendoring

Applied uniformly by `scripts/vendor-harness.mjs` (rerunnable with `--force`):

1. Only `src/` and `package.json` are copied; upstream tests, build
   configuration, and repository tooling are not vendored.
2. Each manifest is marked `private` and stripped of `publishConfig`,
   `repository`, `files`, `scripts`, and `devDependencies`.
   `peerDependencies` are kept **only for packages in the vendored set** —
   Node resolves the real (non-symlinked) import paths from each package's
   own `node_modules`, so dropped peers would break `tsx`/Node resolution.
   Peers not vendored here are type-only imports, erased at runtime.
3. `main`, `types`, and `exports` are remapped from the built `lib/` layout
   to the TypeScript `src/` layout so packages run directly from source via
   `tsx` (dev) and `tsdown` (prod bundle).
4. Build-time-only subpath exports that have no source equivalent (the
   typert remote-binding entries of `@deepseek-ai/dsh-llm`) are dropped;
   MailMinder runs the agent loop in-process and never uses them.

## Local patches to vendored sources

Two vendored files carry small local patches (recorded here per the policy
above). Everything else is byte-identical to the upstream `src/`.

1. `session/session-persistence-jsonl/src/format.ts` —
   `encodeProvenanceForStorage` now guards
   `encodeSeqRanges(record.sourceEventSeqs ?? [])`. This workspace typechecks
   with `exactOptionalPropertyTypes` off, where the `in` check does not narrow
   the optional property; the guard also prevents a runtime crash on a
   present-but-undefined value. `[]` round-trips as an empty provenance list.
2. `packages/agent-core/src/llm/sse.ts` (MailMinder's own vendored copy of
   `dsh-llm-deepseek/sse.ts`, not under this directory) — `BufferSource`
   (DOM) replaced with `ArrayBuffer | ArrayBufferView` for Node/undici typing.

## Packages vendored

| Package | Role in MailMinder |
| --- | --- |
| `@deepseek-ai/cordis` | plugin framework: Context, services, DI, events |
| `@deepseek-ai/cosmokit` | cordis utility primitives |
| `@deepseek-ai/schemastery` | type-safe schema/validation library |
| `@deepseek-ai/dsh-scope` | scoped execution context |
| `@deepseek-ai/dsh-session` | conversation `Session` model and store |
| `@deepseek-ai/dsh-system-prompt` | system prompt assembly (persona, tool ordering) |
| `@deepseek-ai/dsh-tools` | tool definition and execution service |
| `@deepseek-ai/dsh-agent` | agent definition registry |
| `@deepseek-ai/dsh-agent-loop` | the agent loop: LLM calls, tool execution, session events |
| `@deepseek-ai/dsh-llm` | provider-neutral LLM runtime and `LlmAdapter` interface |
| `@deepseek-ai/dsh-llm-retry` | provider retry policy execution |
| `@deepseek-ai/dsh-session-persistence` | persistence plugin interface (`JsonlSessionPersistence` base) |
| `@deepseek-ai/dsh-session-persistence-jsonl` | JSONL session-log persistence |
| `@deepseek-ai/dsh-session-title` | deterministic session title fallback |
| `@deepseek-ai/dsh-brand` | branding/type utilities |
| `@deepseek-ai/dsh-util-crypto` | random ID helpers |
| `@deepseek-ai/dsh-timeout` | timer-safe timeout utilities |
| `@deepseek-ai/dsh-typert-protocol` | in-process protocol runtime used by the LLM service |
| `@deepseek-ai/dsh-settings` | settings sections (required by the agent loop) |
| `@deepseek-ai/dsh-invariants` | runtime invariant checks |
| `@deepseek-ai/dsh-code-runtime` | code-execution tool types (referenced by the tools runtime) |
| `@deepseek-ai/dsh-user-approval` | approval-channel types (referenced by the tools runtime) |
| `@deepseek-ai/dsh-attachment` | image-attachment types (referenced by the LLM runtime) |
| `@deepseek-ai/dsh-session-projection` | session-projection types (referenced by the title service) |
