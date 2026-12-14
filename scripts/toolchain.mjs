/**
 * Shared, repo-local toolchain helpers for the dsh-gui build CLI and the
 * per-plugin install scripts under `plugins/<id>/install.mjs`.
 *
 * The repository root holds the sources, the pinned submodules and the build
 * scripts; the runtime root holds `.dsh`, `.harness`, `.toolchain`,
 * `.pnpm-store` and the entry exe. Both roots resolve regardless of the module
 * that imports this file, and every pnpm call is pinned to the bootstrap copy
 * under `.toolchain/` with the store at `.pnpm-store/` — a system pnpm or a
 * global store is never used.
 */

import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveRuntimeRoot } from './harness-runtime.mjs'
import { removeTree } from './remove-tree.mjs'

/** Repository root: scripts/toolchain.mjs -> <repo>/. */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
/** Runtime root: holds `.dsh`, `.harness`, `.toolchain`, `.pnpm-store` and the entry exe. */
export const RUNTIME_ROOT = resolveRuntimeRoot(ROOT)
export const TOOLCHAIN = join(RUNTIME_ROOT, '.toolchain')
export const STORE = join(RUNTIME_ROOT, '.pnpm-store')
export const HARNESS = join(ROOT, 'deepseek-harness')
export const PLUGINS = join(ROOT, 'plugins')
export const WEB_HOME = join(RUNTIME_ROOT, '.dsh')
/** Global agent-config template (docs/skills) filled into `<WEB_HOME>` itself on every build. */
export const GLOBAL_AGENTS_TEMPLATE = join(ROOT, 'global_template.agents')
export const IS_WINDOWS = process.platform === 'win32'
export const BIN_NAME = IS_WINDOWS ? 'dsh-gui.exe' : 'dsh-gui'
/** Entry exe the shell launches, written at the runtime root. */
export const ENTRY_EXE = join(RUNTIME_ROOT, BIN_NAME)
export const PNPM_VERSION = '11.7.0'

/**
 * Run a command with inherited stdio.
 * @param {string} command - executable to spawn.
 * @param {string[]} args - arguments, verbatim.
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv, shell?: boolean }} [options] - spawn options.
 */
export function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? ROOT,
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: 'inherit',
    shell: options.shell ?? (IS_WINDOWS && /\.(cmd|bat)$/i.test(command)),
  })
  if (result.error) throw new Error(`failed to spawn ${command}: ${result.error.message}`)
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited with code ${result.status}`)
  }
}

/** The pinned pnpm shim under .toolchain, or null when not bootstrapped yet. */
export function resolvePnpmShim() {
  const candidates = IS_WINDOWS
    ? [join(TOOLCHAIN, 'pnpm.cmd'), join(TOOLCHAIN, 'node_modules', '.bin', 'pnpm.cmd'), join(TOOLCHAIN, 'pnpm.CMD')]
    : [join(TOOLCHAIN, 'pnpm'), join(TOOLCHAIN, 'bin', 'pnpm'), join(TOOLCHAIN, 'node_modules', '.bin', 'pnpm')]
  return candidates.find(existsSync) ?? null
}

/**
 * pnpm's JS entry under .toolchain, or null. Calling `node <entry>` directly
 * avoids the platform shims (.cmd needs a shell on Windows, which also trips
 * the DEP0190 args-with-shell warning) and works identically everywhere.
 *
 * Prefer `pnpm.mjs` over the Corepack compatibility shim `pnpm.cjs`: pnpm's
 * internal `runPnpmCli` re-invokes itself through `process.execPath` only when
 * `basename(process.argv[1]) === 'pnpm.mjs'`, otherwise it falls back to
 * spawning a bare `pnpm` on PATH.
 * @param {string} [toolchain] - `.toolchain` prefix directory.
 */
export function pnpmEntry(toolchain = TOOLCHAIN) {
  const candidates = [
    join(toolchain, 'node_modules', 'pnpm', 'bin', 'pnpm.mjs'),
    join(toolchain, 'lib', 'node_modules', 'pnpm', 'bin', 'pnpm.mjs'),
    join(toolchain, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'),
    join(toolchain, 'lib', 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'),
  ]
  return candidates.find(existsSync) ?? null
}

export function hasPnpm() {
  return pnpmEntry() !== null || resolvePnpmShim() !== null
}

/**
 * Directories under a `.toolchain` prefix that hold the pinned `pnpm` shim.
 * `npm install --global --prefix <dir>` writes shims straight into `<dir>` on
 * Windows (`pnpm.cmd`) and into `<dir>/bin` on POSIX (`pnpm`).
 * @param {string} [toolchain] - `.toolchain` prefix directory.
 * @param {boolean} [isWindows] - whether to use the Windows layout.
 * @param {string | null} [shim] - resolved pnpm shim path, when known.
 * @returns {string[]} ordered, deduplicated bin directories to prepend to PATH.
 */
export function toolchainBinDirs(
  toolchain = TOOLCHAIN,
  isWindows = IS_WINDOWS,
  shim = toolchain === TOOLCHAIN && isWindows === IS_WINDOWS ? resolvePnpmShim() : null,
) {
  const dirs = []
  const add = (dir) => {
    if (!dirs.includes(dir)) dirs.push(dir)
  }
  if (shim !== null) add(dirname(shim))
  if (isWindows) {
    add(toolchain)
  } else {
    add(join(toolchain, 'bin'))
    add(toolchain)
  }
  return dirs
}

/** PATH that resolves `pnpm` (and any nested pnpm it spawns) to the pinned toolchain. */
export function pinnedPath(basePath = process.env.PATH ?? '') {
  const prefix = toolchainBinDirs().join(delimiter)
  return basePath === '' ? prefix : `${prefix}${delimiter}${basePath}`
}

/**
 * Env for the pinned pnpm. Prepending the toolchain forces any nested `pnpm`
 * (the `verify-deps-before-run` install that `pnpm run build` spawns when deps
 * are stale) to resolve to the pinned build rather than a system pnpm, and
 * pinning the store makes that nested install share the repo-local store.
 * @param {NodeJS.ProcessEnv} [extra] - additional environment overrides.
 */
export function pnpmEnv(extra = {}) {
  return { ...extra, PATH: pinnedPath(), pnpm_config_store_dir: STORE }
}

/**
 * Run the pinned pnpm (bootstrap it first if needed).
 * @param {string[]} args - pnpm arguments.
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [options] - spawn options.
 */
export function pnpm(args, options = {}) {
  const env = pnpmEnv(options.env)
  const entry = pnpmEntry()
  if (entry) {
    run('node', [entry, ...args], { ...options, env })
    return
  }
  const shim = resolvePnpmShim()
  if (!shim) throw new Error('pnpm is not bootstrapped yet — run "npm run setup" once.')
  run(shim, args, { ...options, env })
}

/**
 * npm's JS entry beside the running node, or null. On Windows `npm` is only a
 * `.cmd` shim: Node refuses to spawn it directly (ENOENT) and rejects the shim
 * path itself, so the bootstrap runs the JS entry through `node` instead of
 * going through a shell.
 */
export function npmEntry() {
  const candidates = [
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(dirname(process.execPath), 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]
  return candidates.find(existsSync) ?? null
}

/** Install pnpm@11.7.0 into .toolchain with a repo-local npm cache. */
export function bootstrapPnpm() {
  if (hasPnpm()) return
  mkdirSync(TOOLCHAIN, { recursive: true })
  const args = ['install', '--global', '--prefix', TOOLCHAIN, '--cache', join(TOOLCHAIN, 'npm-cache'), `pnpm@${PNPM_VERSION}`]
  const entry = npmEntry()
  if (entry !== null) run('node', [entry, ...args])
  else run('npm', args, { shell: IS_WINDOWS })
  if (!hasPnpm()) throw new Error('pnpm bootstrap did not produce an entry under .toolchain')
}

/**
 * Fill a directory tree from a template without overwriting anything: a target
 * file that already exists is left byte-for-byte intact, so edits a user made
 * to the installed copy survive every build, and only genuinely missing files
 * are written. Files with no template counterpart are likewise left alone.
 *
 * A template may hold a checkout that is deployed by its own rule
 * (`copyTreeOverwrite`); `options.skip` lists such template-relative subtrees
 * (POSIX paths) so the generic fill leaves them out. Git metadata (a
 * checkout's `.git` file) is never copied.
 * @param {string} source - template directory to copy from.
 * @param {string} target - directory to fill.
 * @param {{ skip?: readonly string[] }} [options] - template-relative paths
 *   (POSIX separators) whose subtrees stay out of the generic fill.
 * @returns {number} how many files were written.
 */
export function fillTreeFromTemplate(source, target, options = {}) {
  const skip = new Set((options.skip ?? []).map(normalizeTemplatePath))
  return fillTree(source, target, '', skip)
}

/**
 * Copy an external reference tree over its installed copy, replacing whatever
 * the previous build left there. This is the rule for third-party read-only
 * content (the `docs/awesome-design-md` reference submodule): upstream owns
 * those files, so a build restores them instead of preserving local edits, and
 * stale files from an older upstream revision disappear.
 * @param {string} source - template directory whose content is authoritative.
 * @param {string} target - installed directory to replace.
 * @returns {number} how many files were written.
 */
export function copyTreeOverwrite(source, target) {
  removeTree(target)
  return copyTree(source, target)
}

/** POSIX form of a template-relative path, whatever separator the caller used. */
function normalizeTemplatePath(path) {
  return path.split(/[\\/]/).filter(Boolean).join('/')
}

function fillTree(source, target, prefix, skip) {
  mkdirSync(target, { recursive: true })
  let written = 0
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name === '.git') continue
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (skip.has(relative)) continue
    const from = join(source, entry.name)
    const to = join(target, entry.name)
    if (entry.isDirectory()) written += fillTree(from, to, relative, skip)
    else if (entry.isFile() && !existsSync(to)) {
      copyFileSync(from, to)
      written += 1
    }
  }
  return written
}

function copyTree(source, target) {
  mkdirSync(target, { recursive: true })
  let written = 0
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name === '.git') continue
    const from = join(source, entry.name)
    const to = join(target, entry.name)
    if (entry.isDirectory()) written += copyTree(from, to)
    else if (entry.isFile()) {
      copyFileSync(from, to)
      written += 1
    }
  }
  return written
}

/** Path prefix an installed `AGENTS.md` used before the template moved into the harness home. */
const LEGACY_AGENTS_HOME_PREFIX = '$env:DSH_HOME/.agents/'

/**
 * Merge a retired `<DSH_HOME>/.agents/` install into the harness home itself.
 *
 * The global agent template used to land under `<DSH_HOME>/.agents/`, selected
 * through a `DSH_AGENTS_HOME` override. The shell sets no override any more, so
 * nothing scans the retired tree: its docs and skills stop loading as soon as an
 * installation no longer points there. Copy every missing file up into
 * `<DSH_HOME>/` under the same no-overwrite rule as the template fill, then
 * remove the retired tree only once every file it held now lives beside the
 * home. A file that exists only there keeps the tree in place and is reported
 * instead of deleted.
 *
 * @param {string} home - harness home (`<DSH_HOME>`).
 * @returns {{ merged: number, removed: boolean, kept: string[] }} files copied
 *   up, whether the retired tree was removed, and the relative paths that kept
 *   it in place.
 */
export function migrateLegacyAgentsHome(home) {
  const legacy = join(home, '.agents')
  if (!existsSync(legacy)) return { merged: 0, removed: false, kept: [] }
  const merged = fillTreeFromTemplate(legacy, home)
  const kept = []
  const collect = (directory, prefix) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const relative = prefix === '' ? entry.name : join(prefix, entry.name)
      if (entry.isDirectory()) collect(join(directory, entry.name), relative)
      // The fill copies regular files only; anything else has no counterpart
      // under the home yet, so it keeps the retired tree from being removed.
      else if (!entry.isFile() || !existsSync(join(home, relative))) kept.push(relative)
    }
  }
  collect(legacy, '')
  const removed = kept.length === 0
  if (removed) removeTree(legacy)
  return { merged, removed, kept }
}

/**
 * Point an installed `AGENTS.md` at the current template location.
 *
 * The install never rewrites an existing `AGENTS.md` so user edits (a persona
 * block, for one) survive every build, which also pinned path references
 * written for the retired `<DSH_HOME>/.agents/` layout forever. Rewrite only
 * those references; every other byte stays as it was.
 *
 * @param {string} file - installed `AGENTS.md`.
 * @returns {number} how many references were rewritten.
 */
export function repairLegacyAgentsReferences(file) {
  const source = readFileSync(file, 'utf8')
  const parts = source.split(LEGACY_AGENTS_HOME_PREFIX)
  if (parts.length === 1) return 0
  writeFileSync(file, parts.join('$env:DSH_HOME/'))
  return parts.length - 1
}

/**
 * Resolve a spawnable cargo/rustc pair.
 *
 * On Windows, `cargo` on PATH is often a rustup PROXY SYMLINK
 * (cargo.exe -> rustup.exe). Some restricted execution contexts (the dsh-gui
 * shell hosting this build) refuse to spawn through that reparse point
 * (EPERM), while the real toolchain binary under
 * `<rustupHome>/toolchains/<tc>/bin/cargo.exe` spawns fine. When the PATH
 * `cargo` cannot be spawned, prefer the real toolchain binary; the caller then
 * also pins RUSTC/RUSTUP_TOOLCHAIN through {@link cargoToolchainEnv} so cargo
 * resolves rustc to a real binary as well.
 * @returns {string|null} absolute path to a real cargo.exe, or null to keep bare `cargo`.
 */
export function resolveCargo() {
  if (!IS_WINDOWS) return null
  // Prefer a bare `cargo` that actually spawns (normal terminals, non-rustup installs).
  const probe = spawnSync('cargo', ['--version'], { stdio: 'ignore', shell: false })
  if (probe.error === undefined || probe.error.code !== 'EPERM') return null
  // Bare cargo is blocked: hunt the rustup toolchains for a real cargo.exe.
  const homes = [join(process.env.USERPROFILE ?? '', '.rustup'), join(process.env.RUSTUP_HOME ?? '', '').trim(), 'D:\\.rustup']
    .filter((p) => p !== '' && p !== '.')
  for (const home of homes) {
    const tc = join(home, 'toolchains')
    if (!existsSync(tc)) continue
    let entries = []
    try { entries = readdirSync(tc) } catch { continue }
    const candidates = entries
      .map((name) => join(tc, name, 'bin', 'cargo.exe'))
      .filter((p) => { try { return existsSync(p) && statSync(p).size > 0 } catch { return false } })
    if (candidates.length > 0) return candidates[0]
  }
  return null
}

/**
 * The RUSTC/RUSTUP_TOOLCHAIN overrides that a resolved real `cargo.exe` needs,
 * or an empty object for a bare cargo. `cargoBinary` is
 * `<rustupHome>/toolchains/<tc>/bin/cargo.exe`, so the toolchain directory
 * carries both the matching rustc and the toolchain name.
 * @param {string|null} cargoBinary - result of {@link resolveCargo}.
 * @returns {NodeJS.ProcessEnv} environment overrides to merge into the spawn env.
 */
export function cargoToolchainEnv(cargoBinary) {
  if (cargoBinary === null) return {}
  const toolchainDir = dirname(dirname(cargoBinary))
  return {
    RUSTC: join(toolchainDir, 'bin', 'rustc.exe'),
    RUSTUP_TOOLCHAIN: basename(toolchainDir),
  }
}
