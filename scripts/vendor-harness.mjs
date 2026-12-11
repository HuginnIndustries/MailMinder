/**
 * Vendor the selected DeepSeek Harness packages into packages/harness/.
 *
 * Source of truth: ../use_for_agent_core/deepseek-harness-master (the
 * deepseek-harness checkout). Only `src/` and `package.json` are copied;
 * tests, build configs, and repo tooling are not. Each vendored manifest is
 * rewritten to run from TypeScript source inside this workspace:
 *
 *   - `private: true`
 *   - `publishConfig` / `repository` / `files` / `scripts` / `devDependencies`
 *     removed; `peerDependencies` kept only for packages that are themselves
 *     vendored (the rest are type-only imports, erased at runtime; keeping
 *     workspace peers lets Node resolve the real peer imports from each
 *     package's own node_modules)
 *   - `main` / `types` / `exports` remapped from the built `lib/` layout to
 *     the source `src/` layout (`lib/x.js` -> `src/x.ts`,
 *     `lib/types/x.d.ts` -> `src/x.ts`)
 *
 * The vendored code is MIT-licensed; see packages/harness/NOTICE.md.
 *
 * Usage: node scripts/vendor-harness.mjs [--force]
 */

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'use_for_agent_core', 'deepseek-harness-master')
const target = join(root, 'packages', 'harness')
const force = process.argv.includes('--force')

/** Harness packages vendored for the MailMinder agent core, source -> destination. */
const PACKAGES = [
  ['vendor/cordis', 'core/cordis'],
  ['vendor/cosmokit', 'core/cosmokit'],
  ['vendor/schemastery', 'core/schemastery'],
  ['packages/core/scope', 'core/scope'],
  ['packages/core/session', 'core/session'],
  ['packages/core/system-prompt', 'core/system-prompt'],
  ['packages/core/tools', 'core/tools'],
  ['packages/core/agent', 'core/agent'],
  ['packages/core/agent-loop', 'core/agent-loop'],
  ['packages/code-runtime/code-runtime', 'core/code-runtime'],
  ['packages/interaction/user-approval', 'core/user-approval'],
  ['packages/llm/llm', 'llm/llm'],
  ['packages/llm/llm-retry', 'llm/llm-retry'],
  ['packages/attachment/attachment', 'llm/attachment'],
  ['packages/session/session-persistence', 'session/session-persistence'],
  ['packages/session/session-persistence-jsonl', 'session/session-persistence-jsonl'],
  ['packages/session/session-title', 'session/session-title'],
  ['packages/session/session-projection', 'session/session-projection'],
  ['packages/util/brand', 'util/brand'],
  ['packages/util/crypto', 'util/crypto'],
  ['packages/util/timeout', 'util/timeout'],
  ['packages/typert/protocol', 'typert/protocol'],
  ['packages/settings/settings', 'settings/settings'],
  ['packages/runtime-diagnostics/invariants', 'diagnostics/invariants'],
]

/** Remap one built-artifact specifier to its source equivalent. */
function toSourcePath(spec) {
  if (typeof spec !== 'string') return spec
  let lib
  if (spec.startsWith('./lib/')) lib = spec.slice('./lib/'.length)
  else if (spec.startsWith('lib/')) lib = spec.slice('lib/'.length)
  else return spec
  if (lib.startsWith('types/')) lib = lib.slice('types/'.length)
  return `./src/${lib.replace(/\.d\.ts$/, '.ts').replace(/\.(mjs|cjs)$/, '.ts').replace(/\.js$/, '.ts')}`
}

/** Package names that will exist in the workspace after vendoring. */
const VENDORED_NAMES = new Set(
  PACKAGES.map(([from]) => JSON.parse(readFileSync(join(source, from, 'package.json'), 'utf8')).name),
)

/** Rewrite a vendored package manifest for in-workspace source resolution. */
function rewriteManifest(raw, srcDir) {
  const pkg = JSON.parse(raw)
  delete pkg.publishConfig
  delete pkg.repository
  delete pkg.files
  delete pkg.scripts
  delete pkg.devDependencies
  delete pkg.bin // CLI entry points (e.g. cordis/bin.js) are not vendored
  if (pkg.peerDependencies !== undefined) {
    const original = Object.keys(pkg.peerDependencies)
    const kept = Object.fromEntries(
      Object.entries(pkg.peerDependencies).filter(([name]) => VENDORED_NAMES.has(name)),
    )
    if (original.length > 0) {
      pkg.peerDependencies = Object.keys(kept).length > 0 ? kept : undefined
      if (original.length > Object.keys(kept).length) {
        console.log(`  note: ${pkg.name} — dropped ${original.length - Object.keys(kept).length} peer(s) not in the vendored set (type-only imports)`)
      }
    }
  }
  pkg.private = true
  if (pkg.main) pkg.main = toSourcePath(pkg.main)
  if (pkg.types) pkg.types = toSourcePath(pkg.types)
  if (pkg.exports) {
    for (const key of Object.keys(pkg.exports)) {
      const value = pkg.exports[key]
      if (key === './package.json') continue
      if (typeof value === 'string') {
        if (value.includes('*')) continue // wildcard src passthrough stays valid
        const mapped = toSourcePath(value)
        pkg.exports[key] = mapped
        if (!existsSync(join(srcDir, mapped.replace(/^\.\//, '')))) {
          delete pkg.exports[key]
          console.log(`  note: dropped ${pkg.name} "${key}" (no source file for ${value})`)
        }
        continue
      }
      const out = {}
      for (const cond of ['types', 'import', 'default']) {
        if (value[cond] === undefined) continue
        if (cond === 'types' && out.default === undefined) out.types = toSourcePath(value[cond])
        else if (cond !== 'types') out.default = toSourcePath(value[cond])
      }
      // Drop require-only (CJS) conditions: this workspace runs ESM source.
      if (value.require !== undefined && out.default === undefined) continue
      pkg.exports[key] = out
      const probe = out.types ?? out.default
      if (probe && !existsSync(join(srcDir, probe.replace(/^\.\//, '')))) {
        delete pkg.exports[key]
        console.log(`  note: dropped ${pkg.name} "${key}" (no source file for ${JSON.stringify(value)})`)
      }
    }
  }
  return pkg
}

/**
 * Local patches applied after copying, so `--force` re-vendoring never
 * silently drops them. Each patch records itself; see NOTICE.md.
 * Keyed by destination package directory.
 */
const LOCAL_PATCHES = {
  'session/session-persistence-jsonl': [
    {
      file: 'src/format.ts',
      find: 'return { ...record, sourceEventSeqs: encodeSeqRanges(record.sourceEventSeqs) }',
      replace: [
        '  // Local null-guard: with exactOptionalPropertyTypes off, `in` does not',
        '  // narrow the optional property, so a present-but-undefined value is possible.',
        '  return { ...record, sourceEventSeqs: encodeSeqRanges(record.sourceEventSeqs ?? []) }',
      ].join('\n'),
    },
  ],
}

function applyLocalPatches(dstName, dstDir) {
  for (const patch of LOCAL_PATCHES[dstName] ?? []) {
    const file = join(dstDir, patch.file)
    const text = readFileSync(file, 'utf8')
    if (!text.includes(patch.find)) {
      if (text.includes(patch.replace)) continue // already patched
      throw new Error(`patch anchor not found in ${file}: ${patch.find.slice(0, 60)}…`)
    }
    writeFileSync(file, text.replace(patch.find, patch.replace))
    console.log(`  patched ${dstName}/${patch.file}`)
  }
}

function copyPackage(from, to) {
  const srcDir = join(source, from)
  const dstDir = join(target, to)
  const srcPkg = join(srcDir, 'package.json')
  if (!existsSync(srcPkg)) throw new Error(`missing manifest: ${srcPkg}`)
  if (existsSync(dstDir)) {
    if (!force) throw new Error(`already vendored: ${dstDir} (use --force to replace)`)
    rmSync(dstDir, { recursive: true, force: true })
  }
  mkdirSync(join(dstDir, 'src'), { recursive: true })
  cpSync(join(srcDir, 'src'), join(dstDir, 'src'), { recursive: true })
  const manifest = rewriteManifest(readFileSync(srcPkg, 'utf8'), srcDir)
  writeFileSync(join(dstDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  applyLocalPatches(to, dstDir)
}

if (!existsSync(source)) {
  console.error(`source checkout not found: ${source}`)
  process.exit(1)
}
for (const [from, to] of PACKAGES) {
  copyPackage(from, to)
  console.log(`vendored ${from} -> packages/harness/${to}`)
}
console.log(`done: ${PACKAGES.length} packages vendored`)
