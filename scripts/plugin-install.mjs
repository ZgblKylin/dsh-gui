/**
 * Shared implementation behind every per-plugin install script
 * `plugins/<id>/install.mjs`.
 *
 * Each wrapper script only owns its identity (id, package directory, submodule
 * hint, and optional build opt-out); the build/install/mount pipeline lives
 * here so every plugin is handled identically:
 *
 *  1. build the package in place when it declares a `build` script (with the
 *     pinned toolchain pnpm and the repo-local store), unless the wrapper
 *     explicitly opts out with `build: false` (prebuilt distribution packages),
 *  2. pin the target profile's pnpm store so plain-terminal and desktop-shell
 *     installs share `.pnpm-store`,
 *  3. `dsh plugin --profile <profile> add link:<package dir>` records the
 *     dependency (a `link:` spec, so edits to the package show up on the next
 *     boot),
 *  4. append an idempotent insert row to `<profile>/cordis.patch.yml`
 *     unless the package mounts itself through `dsh.bundle.patch`; bundle
 *     packages instead remove a matching legacy row written by older versions
 *     of this installer. Plain-package rows use the wrapper's explicit `mount`
 *     entry (id/name plus an optional `config` rendered as the row's config
 *     block) when given, else one derived from the package manifest.
 *
 * Both install functions fast-path an already-satisfied profile: an npm package
 * pinned to an exact version that is installed and mounted is left alone, and a
 * `link:` package whose dependency and mount are recorded skips only the profile
 * write (its build still runs). `npm run rebuild` (or `DSH_PLUGIN_REBUILD=1`)
 * disables both fast paths for a full reinstall.
 *
 * An npm wrapper may pass `<package>@latest` instead of an exact pin, which
 * makes it track the registry's current release. The install resolves that tag
 * to the newest release outside pnpm's release-age window
 * (`minimumReleaseAge`, 24 hours; `DSH_PLUGIN_MIN_AGE_HOURS` overrides the
 * window this pipeline applies) and installs that exact version with the gate
 * left on, so a release published inside the window never lands in the profile
 * lockfile — the plain `pnpm` commands run outside this pipeline reject such an
 * entry. The fast path compares against the same window-allowed version, so an
 * up-to-date profile still skips the resolver. Wrappers with an exact-version
 * `exempt` keep resolving the raw tag first: the exemption names one concrete
 * version.
 *
 * `DSH_PLUGIN_PROFILE` selects the profile (default `web`), and
 * `DSH_PLUGIN_DSH_CLI` replaces the repository's own CLI with a carrier that
 * owns a reserved profile — the desktop app's CLI, which refuses the
 * repository's `dsh` and ships the pnpm it needs. Wrappers stay profile-agnostic
 * and only call the exported install functions.
 */

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { requireHarnessRuntime, submoduleVersion } from './harness-runtime.mjs'
import { isLinkPath, removeTree } from './remove-tree.mjs'
import {
  bootstrapPnpm,
  pinnedPath,
  pnpm,
  ROOT,
  run,
  STORE,
  WEB_HOME,
} from './toolchain.mjs'

/** Profile the wrappers install into; the desktop build re-runs them with `desktop`. */
const profileName = (process.env.DSH_PLUGIN_PROFILE ?? 'web').trim() || 'web'
/**
 * The `dsh` CLI carrier for `plugin` commands, or null for the repository's own.
 *
 * A reserved profile (the desktop app's) is only accepted by its own CLI, which
 * already carries the pnpm it needs: selecting it here is what makes the shared
 * pipeline profile-agnostic without teaching it about the desktop layout.
 */
const carrier = (process.env.DSH_PLUGIN_DSH_CLI ?? '').trim() || null

/** Synchronous `require` for the compatibility evaluator shipped by the dsh runtime. */
const requireFromHere = createRequire(import.meta.url)

/**
 * The argument that disables pnpm's supply-chain release-age gate for one command.
 *
 * A build installs versions that may be younger than `minimumReleaseAge` (the
 * wrappers pin exact releases, and an upgrade often happens right after the
 * release). pnpm normally records those exact picks in
 * `minimumReleaseAgeExclude`, but a profile repaired outside a clean resolution
 * can hold lockfile entries that the next command's verification rejects
 * without a non-interactive way to approve them. The build therefore disables
 * the gate for its own plugin commands: the wrappers' exact pins still decide
 * every version they install.
 *
 * Third-party wrappers that track `<package>@latest` are the exception: their
 * install passes the tag through to pnpm without the gate override, so pnpm
 * picks the newest release outside the window and the profile lockfile never
 * carries an entry the next plain `pnpm` command would reject. The version the
 * update checker compares against follows the same window (see
 * resolveInstallableSpec), so the row reports an update only once pnpm would
 * actually install it.
 */
const RELEASE_AGE_ARG = '--config.minimumReleaseAge=0'

/** Release-age window applied to `@latest` plugin installs when unset. */
const DEFAULT_RELEASE_AGE_HOURS = 24

/**
 * The release-age window this process applies to third-party `@latest`
 * installs, in hours. `DSH_PLUGIN_MIN_AGE_HOURS` overrides the 24-hour default
 * for deployments that configure pnpm's `minimumReleaseAge` differently.
 * @returns {number} non-negative hour count.
 */
export function releaseAgeHours() {
  const raw = (process.env.DSH_PLUGIN_MIN_AGE_HOURS ?? '').trim()
  if (raw === '') return DEFAULT_RELEASE_AGE_HOURS
  const hours = Number(raw)
  return Number.isFinite(hours) && hours >= 0 ? hours : DEFAULT_RELEASE_AGE_HOURS
}

/** Whether this build disables pnpm's release-age gate for plugin commands. */
function releaseAgeDisabled() {
  return process.env.DSH_PLUGIN_MIN_AGE === '0'
}

/** Add the release-age override to a pnpm-forwarded plugin command. */
function withReleaseAgeOverride(args) {
  if (!releaseAgeDisabled() || args.includes(RELEASE_AGE_ARG)) return args
  // The exemption subcommands are parsed by dsh itself, not forwarded to pnpm.
  if (args.includes('allow-version') || args.includes('revoke-version')) return args
  return [...args, RELEASE_AGE_ARG]
}

/**
 * Run one `dsh plugin ...` command against the selected profile.
 *
 * Without a carrier this is the repository runtime's CLI run through node, with
 * the pinned toolchain prepended to PATH: `dsh plugin` forwards to `pnpm`, so
 * the compatible pinned pnpm must win over any system install. With a carrier
 * the carrier is spawned directly and PATH is left alone — it carries its own
 * package manager and is the only CLI allowed to touch a reserved profile.
 * @param {string} dshHome - the harness home holding the profile.
 * @param {string} profile - profile name inside `dshHome/profiles`.
 * @param {string | null} cliCarrier - CLI carrier, or null for the repository CLI.
 * @param {string[]} args - arguments after the CLI, e.g.
 *   `['plugin', '--profile', 'web', 'add', spec]`.
 */
function runProfileCommand(dshHome, profile, cliCarrier, args, options = {}) {
  // A `@latest` install must let pnpm apply its own release-age window, so it
  // opts out of the build-time gate override (`allowYoung: false`).
  const effective = options.allowYoung === false ? args : withReleaseAgeOverride(args)
  if (cliCarrier !== null) {
    run(cliCarrier, effective, { env: { DSH_HOME: dshHome } })
    return
  }
  // Fails loud when the pinned dsh CLI is not installed for the configured
  // runtime (`harness.json`), with the runtime-specific remedy.
  const cli = requireHarnessRuntime(ROOT)
  run('node', [cli.bin, ...effective], {
    env: {
      DSH_HOME: dshHome,
      PATH: pinnedPath(),
    },
  })
}

/** Run one `dsh plugin ...` command against the wrapper-selected profile. */
function runPluginCommand(dshHome, args, options = {}) {
  runProfileCommand(dshHome, profileName, carrier, args, options)
}

/**
 * Load the profile-compatibility evaluator of the dsh installation that will
 * judge the profile.
 *
 * The evaluator is the runtime's own — with its exact engines-first rule and
 * semver behavior — so a pre-install scan cannot drift from the admission gate.
 * The npm runtime keeps it under the harness install; a source runtime exposes
 * the built package under the submodule checkout. Callers may pass an explicit
 * module and version (the desktop build hands over the freshly compiled source
 * tree, whose runtime is not installed into this repository).
 * @param {{ compatibilityModule?: string, runtimeVersion?: string }} [options]
 * @returns {{ evaluate: (manifest: object, exemptions: Record<string, string[]>, runtimeVersion?: string) => object | undefined,
 *   readExemptions: (profileDir: string) => Record<string, string[]>,
 *   runtimeVersion: string } | null} evaluator, or null when unavailable.
 */
function loadCompatibilityApi(options = {}) {
  let modulePath = options.compatibilityModule ?? process.env.DSH_PLUGIN_COMPAT_MODULE?.trim() ?? undefined
  let runtimeVersion = options.runtimeVersion ?? process.env.DSH_PLUGIN_COMPAT_VERSION?.trim() ?? undefined
  if (modulePath === undefined || modulePath === '') {
    const resolved = requireHarnessRuntime(ROOT)
    const candidates = resolved.runtime === 'npm'
      ? [join(resolved.installDir, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js')]
      : []
    candidates.push(join(resolved.cwd, 'packages', 'boot', 'app-boot', 'lib', 'index.js'))
    modulePath = candidates.find((candidate) => existsSync(candidate))
    runtimeVersion ??= resolved.version
  }
  if (modulePath === undefined || !existsSync(modulePath)) return null
  let api
  try {
    api = requireFromHere(modulePath)
  } catch {
    return null
  }
  if (typeof api.evaluatePluginCompatibility !== 'function' || typeof api.readProfileVersionExemptions !== 'function') {
    return null
  }
  runtimeVersion ??= api.getDshRuntimeVersion()
  if (typeof runtimeVersion !== 'string' || runtimeVersion === '') return null
  return {
    evaluate: api.evaluatePluginCompatibility,
    readExemptions: api.readProfileVersionExemptions,
    runtimeVersion,
  }
}

/**
 * Installed direct dependencies the running dsh version rejects.
 *
 * Mirrors the admission gate the CLI applies after every package operation: a
 * dependency whose installed manifest declares an `engines.dsh` range, or dsh
 * peer ranges, that exclude the runtime is unusable. Exempted exact versions are
 * accepted risk and stay. Unreadable installed manifests and unparsable
 * requirements are reported as incompatible so they cannot block a later install
 * silently.
 * @param {{ dshHome?: string, profile?: string, compatibilityModule?: string,
 *   runtimeVersion?: string }} [options] - overrides for the carrier-driven
 *   desktop build; defaults are the wrapper-selected profile and the repository
 *   runtime.
 * @returns {{ profileDir: string, runtimeVersion: string | null,
 *   unavailable: boolean, incompatible: { name: string, version: string, spec: string, requirements: Record<string, string> }[] }}
 */
export function findIncompatiblePlugins(options = {}) {
  const dshHome = options.dshHome ?? WEB_HOME
  const profile = options.profile ?? profileName
  const profileDir = join(dshHome, 'profiles', profile)
  const manifestPath = join(profileDir, 'package.json')
  const empty = { profileDir, runtimeVersion: null, unavailable: false, incompatible: [] }
  if (!existsSync(manifestPath)) return empty
  const api = loadCompatibilityApi(options)
  if (api === null) return { ...empty, unavailable: true }
  const profileManifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const dependencies = {
    ...profileManifest.devDependencies,
    ...profileManifest.dependencies,
    ...profileManifest.optionalDependencies,
  }
  const exemptions = api.readExemptions(profileDir)
  const incompatible = []
  for (const [name, spec] of Object.entries(dependencies)) {
    const installedPath = join(profileDir, 'node_modules', ...name.split('/'), 'package.json')
    if (!existsSync(installedPath)) continue
    let installed
    try {
      installed = JSON.parse(readFileSync(installedPath, 'utf8'))
    } catch {
      continue
    }
    try {
      const issue = api.evaluate(installed, exemptions, api.runtimeVersion)
      if (issue === undefined || issue.exempted) continue
      incompatible.push({ name, version: issue.version, spec, requirements: issue.requirements })
    } catch (error) {
      incompatible.push({ name, version: String(installed.version ?? 'unknown'), spec, requirements: { error: error.message } })
    }
  }
  return { ...empty, runtimeVersion: api.runtimeVersion, incompatible }
}

/**
 * Report installed direct dependencies the running dsh version rejects.
 *
 * A harness upgrade can leave the previous build's plugin family in the
 * profile, at a version whose declared dsh range predates the running release.
 * Such a range does not prove the plugin cannot load: the harness keeps an
 * unchanged installed dependency when another package is added, and profile
 * startup disables and reports the rows the running release refuses. A package
 * this repository does not own has no later step to reinstall it, so the scan
 * reports the package instead of removing it and names the requirement that
 * failed, which lets the operator upgrade the plugin or grant the exact
 * version.
 * @param {{ dshHome?: string, profile?: string, compatibilityModule?: string,
 *   runtimeVersion?: string }} [options] - the desktop step passes the freshly
 *   built evaluator and its version explicitly.
 * @returns {{ name: string, version: string, spec: string,
 *   requirements: Record<string, string> }[]} the rejected installed packages,
 *   still installed.
 */
export function reportIncompatiblePlugins(options = {}) {
  const dshHome = options.dshHome ?? WEB_HOME
  const profile = options.profile ?? profileName
  if (!existsSync(join(dshHome, 'profiles', profile, 'package.json'))) {
    console.log(`  no ${profile} profile yet — skipping the compatibility report`)
    return []
  }
  const found = findIncompatiblePlugins({ ...options, dshHome, profile })
  if (found.unavailable) {
    console.log('  compatibility scan skipped: the running dsh exposes no profile compatibility evaluator')
    return []
  }
  if (found.incompatible.length === 0) {
    console.log(`  no installed plugin declares a dsh requirement that rejects ${String(found.runtimeVersion)}`)
    return []
  }
  console.log(`\n==> ${found.incompatible.length} installed plugin(s) declare a dsh requirement that rejects ${String(found.runtimeVersion)}`)
  for (const item of found.incompatible) {
    const requirements = Object.entries(item.requirements).map(([name, range]) => `${name}@${range}`).join(', ')
    console.log(`  ${item.name}@${item.version} (${item.spec}) — ${requirements}`)
  }
  console.log('  kept in the profile: startup disables and reports a row it rejects; update the plugin or accept the exact version with')
  console.log(`  "dsh plugin --profile ${profile} allow-version <package@version> --dsh-version ${String(found.runtimeVersion)} --accept-risk"`)
  return found.incompatible
}

/**
 * The dsh version a version exemption is keyed to.
 *
 * The repository CLI reports the version it runs; a carrier ships the pinned
 * submodule's release, which is also what the desktop app was built from, so the
 * pinned submodule is the authority there and the exemption needs no repository
 * runtime install.
 * @returns {string} the exact dsh version.
 */
function profileDshVersion() {
  if (carrier === null) return requireHarnessRuntime(ROOT).version
  const version = submoduleVersion(ROOT)
  if (version === null) throw new Error(`cannot read the dsh version from the pinned submodule at ${ROOT}`)
  return version
}

/**
 * Build the plugin package in place. A package without a `build` script ships
 * ready to use (prebuilt `lib/`, or config-only), so installing its dev deps
 * and looking for a build would only fail; its runtime deps resolve from the
 * profile install, which links the package directory as-is.
 * @param {string} packageDir - absolute path to the plugin package.
 */
function buildPackage(packageDir) {
  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
  if (manifest.scripts?.build === undefined) {
    console.log(`  no build script — using ${basename(packageDir)} as shipped, skipping install + build`)
    return
  }
  console.log(`  pnpm install (repo-local store)`)
  pnpm(['install', '--store-dir', STORE], { cwd: packageDir, env: { CI: 'true' } })
  console.log('  pnpm run build')
  // Keep CI=true aligned with the install step above: pnpm 11 sets
  // `enableGlobalVirtualStore = false` under CI and records it in the
  // workspace state, so running `build` without CI makes `verify-deps-before-run`
  // see a setting change and spawn a redundant nested `pnpm install`.
  pnpm(['run', 'build'], { cwd: packageDir, env: { CI: 'true' } })
}

/**
 * Pin the profile's pnpm store. `dsh plugin` runs pnpm with the profile as cwd
 * and without --store-dir; pnpm >=10 reads its settings from
 * pnpm-workspace.yaml, and the unset default store resolves from the invoking
 * environment's home variables, which differ between a plain terminal and the
 * desktop shell. Without the pin, an install made from one context fails the
 * other with ERR_PNPM_UNEXPECTED_STORE. Exported so wrappers that add a package
 * through a direct `dsh plugin add` call (instead of installPlugin) keep the
 * same store/nodeLinker/allowBuilds guarantees.
 *
 * A carrier (the desktop app's CLI) is the exception: every install into its
 * reserved profile runs through that same carrier, its app already linked the
 * profile's `node_modules` from the store its own environment resolves
 * (`<project drive>/.pnpm-store` when its home sits on another drive), and
 * pinning the repository store instead makes pnpm refuse the profile with
 * ERR_PNPM_UNEXPECTED_STORE. The store line is therefore written only for
 * installs that run the repository's own CLI.
 * @param {string} profileDir - absolute path to the profile directory.
 */
export function pinProfileStore(profileDir) {
  mkdirSync(profileDir, { recursive: true })
  const workspacePath = join(profileDir, 'pnpm-workspace.yaml')
  if (!existsSync(workspacePath)) {
    // Mirror the harness's profile template (hoisted linker, no auto peers).
    writeFileSync(workspacePath, 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
  }
  let lines = readFileSync(workspacePath, 'utf8').split(/\r?\n/)
  lines = lines.filter((line) => !/^\s*storeDir\s*:/.test(line))

  // Keep the profile's allowBuilds section (pnpm 11's build-script approval
  // list) but force-deny node-pty: its package ships prebuilt binaries under
  // prebuilds/<platform>-<arch>/, so the install script (a check-only
  // prebuild.js || node-gyp fallback) is a no-op — and pnpm's shell spawn for
  // it is blocked in the sandbox (spawn EPERM). pnpm 11 also writes a
  // placeholder value ('set this to true or false') on
  // ERR_PNPM_IGNORED_BUILDS, which is not a valid boolean and would fail
  // every subsequent install.
  const allowIndex = lines.findIndex((line) => /^\s*allowBuilds\s*:/.test(line))
  let rest = lines
  let section = []
  if (allowIndex >= 0) {
    section = lines.slice(allowIndex + 1)
    const end = section.findIndex((line) => /^\S/.test(line))
    const tail = end === -1 ? [] : section.slice(end)
    section = end === -1 ? section : section.slice(0, end)
    rest = [...lines.slice(0, allowIndex), ...tail]
  }
  section = section.filter((line) => !/^\s*node-pty\s*:/.test(line))
  // The whole section is re-emitted on every install, so its trailing blank
  // lines have to go: keeping them grows the file by one line per install.
  while (section.length > 0 && section.at(-1) === '') section.pop()
  section.push('  node-pty: false')
  while (rest.length > 0 && rest.at(-1) === '') rest.pop()
  if (carrier === null) rest.push('', `storeDir: '${STORE.replace(/'/g, "''")}'`)
  rest.push('', 'allowBuilds:', ...section, '')
  writeFileSync(workspacePath, rest.join('\n'))
}

/**
 * Record the plugin as a `link:` dependency of the selected profile.
 * `dsh plugin add` only writes the dependency; mounting happens separately
 * (or through the package's own bundle layer).
 * @param {string} dshHome - the harness home to install into.
 * @param {string} packageDir - absolute path to the plugin package.
 */
function addDependency(dshHome, packageDir) {
  runPluginCommand(dshHome, ['plugin', '--profile', profileName, 'add', `link:${packageDir}`])
}

/**
 * Extract the mount rows from a cordis patch-list text: each `- insert:` list
 * contributes its `- id:`/`name:` pairs. Comment lines are skipped and
 * indentation is free-form, so a hand-reindented file keeps matching; rows
 * outside an insert list (id-targeted config overrides) are ignored.
 * Names may be single-quoted YAML scalars (e.g. scoped package names like
 * '@linxin666/dsh-pet'); quotes are stripped and `''` escapes are
 * unescaped before the row is returned.
 * @param {string} text - patch-list file content.
 * @returns {{ id: string, name: string }[]}
 */
export function parseInsertRows(text) {
  const rows = []
  let inInsert = false
  let pendingId = null
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue
    if (/^\s*- insert:\s*$/.test(line)) {
      inInsert = true
      pendingId = null
      continue
    }
    if (!inInsert) continue
    const idMatch = /^\s*-\s*id:\s*(\S+)\s*$/.exec(line)
    // A name may be a quoted YAML scalar ('@scope/name'); match the quoted
    // form first so the quotes are not captured as part of the value.
    const nameMatch =
      /^\s*name:\s*'([^']*)'\s*$/.exec(line)
      ?? /^\s*name:\s*(\S+)\s*$/.exec(line)
    if (idMatch !== null) {
      pendingId = idMatch[1]
    } else if (nameMatch !== null && pendingId !== null) {
      rows.push({ id: pendingId, name: (nameMatch[1] ?? nameMatch[2]).replace(/''/g, "'") })
      pendingId = null
    }
  }
  return rows
}

/**
 * Remove legacy insert blocks emitted by mountEntry when a package has since
 * migrated to `dsh.bundle.patch`. Matching both id and package name keeps
 * arbitrary user-authored patch entries untouched. The formatter and all
 * unrelated content are preserved byte-for-byte apart from removed blocks.
 *
 * A row may carry a `config:` block (mountEntry renders per-row settings such as
 * a browser-use provider config as deeper-indented lines). Those lines belong to
 * the row: dropping only the three header lines would orphan the block and make
 * the whole patch unparsable. Continuation lines are exactly the non-empty lines
 * indented deeper than the row's own `- id:` marker, which also stops at a
 * sibling row (same indent) and at the blank line between blocks.
 *
 * @param {string} text - patch-list file content.
 * @param {{ id: string, name: string }} mount - the obsolete manual mount.
 * @returns {{ text: string, removed: number }} rewritten text and match count.
 */
export function removeLegacyInsertBlocks(text, mount) {
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const trailingNewline = /\r?\n$/.test(text)
  const lines = text.split(/\r?\n/)
  const indentOf = (line) => /^[ \t]*/.exec(line)[0].length
  let removed = 0

  for (let index = 0; index + 2 < lines.length;) {
    const insert = /^\s*- insert:\s*$/.test(lines[index])
    const idLine = /^([ \t]*)-[ \t]*id:\s*(\S+)\s*$/.exec(lines[index + 1])
    const quotedName = /^\s*name:\s*'([^']*)'\s*$/.exec(lines[index + 2])?.[1]
    const plainName = /^\s*name:\s*(\S+)\s*$/.exec(lines[index + 2])?.[1]
    const name = (quotedName ?? plainName)?.replace(/''/g, "'")
    if (insert && idLine?.[2] === mount.id && name === mount.name) {
      const rowIndent = idLine[1].length
      let end = index + 3
      while (end < lines.length && lines[end].trim() !== '' && indentOf(lines[end]) > rowIndent) end += 1
      lines.splice(index, end - index)
      removed += 1
      continue
    }
    index += 1
  }

  if (removed === 0) return { text, removed }

  const payload = lines.filter((line) => !/^\s*(?:#.*)?$/.test(line))
  if (payload.length === 0) {
    while (lines.at(-1) === '') lines.pop()
    lines.push('[]')
    if (trailingNewline) lines.push('')
  }
  return { text: lines.join(newline), removed }
}

/**
 * Remove id-targeted override blocks written to a profile patch layer for a
 * retired plugin entry.
 *
 * The retired plugin's installer mounted it through a bundle layer and never
 * wrote an insert row; its settings form instead wrote a top-level override
 * such as `- id: auto-review-model` with a `config:` block. A retired bundle
 * stops supplying that entry, so the leftover override would warn that the
 * entry was not found. Only a top-level block whose id matches is removed, and
 * a block that names a different module is kept; nested rows inside
 * `insert:` lists belong to {@link removeLegacyInsertBlocks}.
 *
 * @param {string} text - patch-list file content.
 * @param {{ id: string, name: string }} override - the retired entry id and its
 *   package name.
 * @returns {{ text: string, removed: number }} rewritten text and match count.
 */
export function removeLegacyOverrideBlocks(text, override) {
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const trailingNewline = /\r?\n$/.test(text)
  const lines = text.split(/\r?\n/)
  let removed = 0

  for (let index = 0; index < lines.length;) {
    if (!/^-[ \t]+id:/.test(lines[index])) {
      index += 1
      continue
    }
    const idMatch = /^-[ \t]+id:[ \t]*(?:'([^']*)'|"([^"]*)"|(\S+))[ \t]*$/.exec(lines[index])
    if (idMatch === null || (idMatch[1] ?? idMatch[2] ?? idMatch[3]) !== override.id) {
      index += 1
      continue
    }
    let end = index + 1
    while (end < lines.length && (lines[end] === '' || /^[ \t]/.test(lines[end]))) end += 1
    const block = lines.slice(index, end)
    const nameLine = block.slice(1).find((line) => /^[ \t]+name:/.test(line))
    const nameMatch = nameLine === undefined
      ? null
      : /^[ \t]+name:[ \t]*(?:'([^']*)'|"([^"]*)"|(\S+))[ \t]*$/.exec(nameLine)
    const presentName = nameMatch === null ? undefined : (nameMatch[1] ?? nameMatch[2] ?? nameMatch[3])
    if (presentName !== undefined && presentName !== override.name) {
      index = end
      continue
    }
    lines.splice(index, end - index)
    removed += 1
  }

  if (removed === 0) return { text, removed }
  const payload = lines.filter((line) => !/^\s*(?:#.*)?$/.test(line))
  if (payload.length === 0) {
    while (lines.at(-1) === '') lines.pop()
    lines.push('[]')
    if (trailingNewline) lines.push('')
  } else if (trailingNewline && lines.at(-1) !== '') {
    lines.push('')
  }
  return { text: lines.join(newline), removed }
}

/** Remove an obsolete installer-owned manual mount from the profile patch. */
function unmountLegacyEntry(profileDir, mount) {
  const patchPath = join(profileDir, 'cordis.patch.yml')
  if (!existsSync(patchPath)) return false
  const result = removeLegacyInsertBlocks(readFileSync(patchPath, 'utf8'), mount)
  if (result.removed === 0) return false
  writeFileSync(patchPath, result.text)
  console.log(`  removed ${result.removed} legacy manual mount for bundle entry '${mount.id}'`)
  return true
}

/**
 * Remove obsolete wrapper-owned dependencies from the selected profile through
 * `dsh plugin ... remove`, so pnpm also prunes their hoisted copies from
 * `node_modules` and rewrites `pnpm-lock.yaml` (a manifest-only edit would
 * leave the stale packages resolvable from the profile root).
 *
 * Only packages recorded in the profile manifest are passed to pnpm, keeping
 * the call a no-op on profiles that were already migrated. The profile and CLI
 * carrier selection matches `installNpmPlugin` / `installPlugin`.
 * @param {string[]} packageNames - bare npm package names to retire.
 * @param {{ dshHome?: string }} [options] - harness home override.
 * @returns {string[]} the manifest-recorded package names that were removed.
 */
export function removeProfileDependencies(packageNames, options = {}) {
  const dshHome = options.dshHome ?? process.env.DSH_HOME ?? WEB_HOME
  const profileDir = pluginProfileDir(dshHome)
  const manifestPath = join(profileDir, 'package.json')
  if (!existsSync(manifestPath)) return []
  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch {
    return []
  }
  const sections = [manifest.dependencies, manifest.devDependencies, manifest.optionalDependencies]
  const present = packageNames.filter((name) => sections.some(
    (section) => section !== null && typeof section === 'object' && Object.hasOwn(section, name),
  ))
  if (present.length === 0) return []
  bootstrapPnpm()
  pinProfileStore(profileDir)
  runPluginCommand(dshHome, ['plugin', '--profile', profileName, 'remove', ...present])
  return present
}

/** Render a single YAML scalar (string, number, boolean, null). */
function yamlScalar(value) {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  const text = String(value)
  // Quote strings that aren't plain alphanumeric/dot/underscore tokens: e.g.
  // scoped package names ('@scope/name') and Windows paths need quoting.
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(text) ? text : `'${text.replace(/'/g, "''")}'`
}

/** Render a config object as indented YAML lines under the row's `config:`. */
function yamlObjectLines(object, indent) {
  const lines = []
  for (const [key, value] of Object.entries(object)) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      lines.push(`${' '.repeat(indent)}${key}:`)
      lines.push(...yamlObjectLines(value, indent + 2))
    } else {
      lines.push(`${' '.repeat(indent)}${key}: ${yamlScalar(value)}`)
    }
  }
  return lines
}

/**
 * Mount a plugin entry into the web composition. The harness scans the
 * Loader's ENTRIES for `dsh.client` declarations, so a plugin stays inert
 * until a cordis.patch.yml insert turns it into an entry. Appends are
 * idempotent (existing rows are parsed back with parseInsertRows, so
 * reindented blocks still match); user content is preserved.
 * @param {string} profileDir - absolute path to the profile directory.
 * @param {{ id: string, name: string, config?: object | null }} mount - the loader
 *   entry to insert; `config` becomes the row's `config:` block (a plain
 *   package whose entry needs per-row settings, e.g. a browser-use provider).
 * @returns {boolean} whether the insert was newly written.
 */
function mountEntry(profileDir, mount) {
  mkdirSync(profileDir, { recursive: true })
  return mountEntryAt(join(profileDir, 'cordis.patch.yml'), mount, [
    '# Your patch layer for this dsh profile, applied after every bundle layer:',
    '# a top-level YAML array of loader patch entries (id-targeted config',
    '# overrides, disables, and insert lists; `!!js` expressions allowed).',
    '[]',
    '',
  ].join('\n'))
}

/**
 * Path of the shell-only overlay layer a plugin wrapper may mount into instead
 * of the profile patch: the desktop shell applies every `*.patch.yml` under
 * `<DSH_HOME>/gui/shell-overlays/` as an extra `--patch` argument when it spawns
 * `dsh web`, so a plugin mounted there never loads in a plain browser page.
 * @param {string} name - the overlay file name without the extension.
 * @param {string} [dshHome] - harness home; defaults to `$DSH_HOME`/`WEB_HOME`.
 * @returns {string} absolute path of the overlay patch file.
 */
export function shellOverlayPatchPath(name, dshHome = process.env.DSH_HOME ?? WEB_HOME) {
  return join(dshHome, 'gui', 'shell-overlays', `${name}.patch.yml`)
}

/**
 * Append an idempotent insert row to one patch file, creating it from `template`
 * when absent.
 * @param {string} patchPath - absolute path of the patch file.
 * @param {{ id: string, name: string, config?: object | null }} mount - the loader
 *   entry to insert.
 * @param {string} template - file content used when the patch file does not exist.
 * @returns {boolean} whether the insert was newly written.
 */
function mountEntryAt(patchPath, mount, template) {
  mkdirSync(dirname(patchPath), { recursive: true })
  if (!existsSync(patchPath)) {
    writeFileSync(patchPath, template)
  }
  const text = readFileSync(patchPath, 'utf8')
  // Match by id, not by the block's exact bytes: a second row with the same
  // id would double-mount the plugin, whatever its formatting or name.
  const existing = parseInsertRows(text).find((row) => row.id === mount.id)
  if (existing !== undefined) {
    if (existing.name !== mount.name) {
      console.warn(`  entry '${mount.id}' already mounts ${existing.name}; keeping it instead of ${mount.name}`)
    } else {
      console.log(`  already mounted as entry '${mount.id}'`)
    }
    return false
  }
  // Quote names that are not plain YAML scalars: scoped package names
  // start with '@', a YAML indicator character, and would make the written
  // row unparsable. parseInsertRows strips the quotes back off on re-read.
  const name = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(mount.name)
    ? mount.name
    : `'${mount.name.replace(/'/g, "''")}'`
  let block = `- insert:\n    - id: ${mount.id}\n      name: ${name}`
  if (mount.config !== undefined && mount.config !== null) {
    block += `\n      config:\n${yamlObjectLines(mount.config, 8).join('\n')}`
  }
  const body = text.split(/\r?\n/).filter((line) => !/^\s*#/.test(line) && !/^\s*$/.test(line)).join('\n')
  let newText
  if (body.trim() === '[]') {
    // Replace the empty default; keep the template comments.
    newText = text.split(/\r?\n/).filter((line) => !/^\s*\[\]\s*$/.test(line)).join('\n').trimEnd() + '\n' + block + '\n'
  } else {
    newText = text.trimEnd() + '\n' + block + '\n'
  }
  writeFileSync(patchPath, newText)
  console.log(`  mounted ${mount.name} as entry '${mount.id}'`)
  return true
}

/**
 * Install one plugin package into the runtime-root profile selected by
 * `DSH_PLUGIN_PROFILE`.
 *
 * The package is always built (it is a `link:` install, so its sources decide
 * what is current); the profile dependency write is skipped when the profile
 * already links this exact directory and the mount state is intact. `npm run
 * rebuild` (`DSH_PLUGIN_REBUILD=1`) disables that fast path.
 *
 * @param {{ id: string, packageDir: string, sourceHint?: string | null,
 *   mount?: { id: string, name: string, config?: object | null } | null,
 *   mountFile?: string | null, build?: boolean }} options
 *   - id: the plugin id (the `plugins/<id>/` wrapper directory name).
 *   - packageDir: absolute path to the plugin package (second-level directory,
 *     or one level deeper for a multi-package distribution-repo submodule).
 *   - sourceHint: optional submodule-init hint shown when the package is missing.
 *   - mount: explicit mount entry for plain packages; overrides the entry
 *     derived from the manifest (usually owned by the wrapper's own
 *     cordis.patch.yml mount recipe). `config` becomes the row's `config:`
 *     block (e.g. a browser-use provider's per-row settings).
 *   - mountFile: mount the row into this patch file instead of the profile
 *     patch. Used for shell-only layers (`shellOverlayPatchPath`) that the
 *     desktop shell applies as an extra `--patch` argument, so the plugin stays
 *     unmounted in a plain browser page. Rejected for packages that declare
 *     `dsh.bundle.patch`.
 *   - build: whether the shared build pipeline may run (default true). Set
 *     false for packages that ship prebuilt output but still declare a
 *     `build` script for upstream development.
 */
export function installPlugin({ id, packageDir, sourceHint = null, mount = null, mountFile = null, build = true }) {
  const manifestPath = join(packageDir, 'package.json')
  if (!existsSync(manifestPath)) {
    const hint = sourceHint === null ? '' : ` — initialize it with: ${sourceHint}`
    throw new Error(`${id}: plugin package not found at ${packageDir}${hint}`)
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const packageName = String(manifest.name ?? basename(packageDir))

  console.log(`\n==> install plugin '${id}' (${packageDir})`)
  bootstrapPnpm()
  if (build) {
    buildPackage(packageDir)
  } else {
    console.log(`  wrapper opted out of build — using ${basename(packageDir)} as shipped`)
  }

  const dshHome = process.env.DSH_HOME ?? WEB_HOME
  const profileDir = pluginProfileDir(dshHome)
  pinProfileStore(profileDir)

  // Fails loud when the pinned dsh CLI is not installed for the configured
  // runtime (`harness.json`), with the runtime-specific remedy. A carrier
  // replaces that CLI, so it is not required then.
  if (carrier === null) requireHarnessRuntime(ROOT)

  // The package is built above either way: a `link:` install has no version to
  // compare, so only the build proves its sources current. What can be skipped
  // is the profile dependency write, which pnpm would re-resolve for nothing.
  if (!reinstallRequested() && linkDependencyUpToDate(profileDir, packageDir, packageName, manifest, mount, mountFile)) {
    console.log(`  profile already links ${packageName} at this directory — skipping "dsh plugin add"`)
    console.log('  reinstall every plugin with "npm run rebuild" (or DSH_PLUGIN_REBUILD=1)')
    console.log(`installed plugin '${id}' into ${profileDir}`)
    return
  }
  addDependency(dshHome, packageDir)

  if (mountFile !== null) {
    if (manifest.dsh?.bundle?.patch !== undefined) {
      throw new Error(
        `${id}: mountFile cannot mount ${packageName} — a package that declares dsh.bundle.patch mounts through its own bundle layer`,
      )
    }
    const mountId = String(mount?.id ?? manifest.dsh?.gui?.mountId ?? packageName.replace(/^dsh-/, ''))
    const mountName = String(mount?.name ?? packageName)
    mountEntryAt(mountFile, { id: mountId, name: mountName, config: mount?.config ?? null }, [
      '# Shell-only plugin layers for the dsh-gui window: the desktop shell applies',
      '# every *.patch.yml here as an extra `--patch` layer when it starts `dsh web`,',
      '# so the plugins mounted in this file never load in a plain browser page.',
      '[]',
      '',
    ].join('\n'))
    console.log(`installed plugin '${id}' into ${profileDir} (mounted in shell overlay ${mountFile})`)
    return
  }

  if (manifest.dsh?.bundle?.patch !== undefined) {
    // A bundle patch plugin mounts itself: `dsh plugin add` reconciles it into
    // dsh.profile.bundles, and its own cordis.patch.yml insert row reaches the
    // composition as a bundle layer. A manual insert would double-mount it.
    const mountId = String(mount?.id ?? manifest.dsh?.gui?.mountId ?? packageName.replace(/^dsh-/, ''))
    const mountName = String(mount?.name ?? packageName)
    unmountLegacyEntry(profileDir, { id: mountId, name: mountName })
    console.log(`  ${packageName} declares dsh.bundle.patch — it mounts through its bundle layer, no cordis.patch.yml insert added`)
    console.log(`installed plugin '${id}' into ${profileDir}`)
    return
  }
  const mountId = String(mount?.id ?? manifest.dsh?.gui?.mountId ?? packageName.replace(/^dsh-/, ''))
  const mountName = String(mount?.name ?? packageName)
  mountEntry(profileDir, { id: mountId, name: mountName, config: mount?.config ?? null })
  console.log(`installed plugin '${id}' into ${profileDir}`)
}

/**
 * Derive the bare package name from an npm install spec (e.g.
 * `dsh-better-sidebar@latest` -> `dsh-better-sidebar`,
 * `@linxin666/dsh-pet@latest` -> `@linxin666/dsh-pet`).
 * @param {string} spec - the npm package spec.
 * @returns {string} the package name.
 */
function packageNameFromSpec(spec) {
  const at = spec.lastIndexOf('@')
  return at > 0 ? spec.slice(0, at) : spec
}

/**
 * The tag or range part of an npm install spec: `name@latest` -> `latest`,
 * `name@^1.2.0` -> `^1.2.0`, bare `name` -> empty string.
 * @param {string} spec - the npm package spec.
 * @returns {string}
 */
function specTag(spec) {
  const name = packageNameFromSpec(spec)
  return spec.startsWith(`${name}@`) ? spec.slice(name.length + 1) : ''
}

/** Read and parse a JSON file; null when it is missing or unparsable. */
function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/**
 * The exact version of an npm spec (`name@1.2.3`, `name@1.2.3-rc.1`), or null
 * when the spec is a tag, range, URL, or git reference.
 *
 * Only an exact pin can be verified against the installed tree; anything else
 * has to go through the resolver, so it is never skipped.
 * @param {string} spec - the npm package spec.
 * @returns {string | null}
 */
function exactSpecVersion(spec) {
  const name = packageNameFromSpec(spec)
  if (!spec.startsWith(`${name}@`)) return null
  const version = spec.slice(name.length + 1)
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version) ? version : null
}

/**
 * Parse a release version into semver precedence parts.
 *
 * Build metadata is ignored, a leading `v` is accepted, and anything else is
 * `null`: an unparseable pair must never claim "newer" and hide an update.
 * @param {string} version - version text.
 * @returns {{ core: number[], prerelease: string[] } | null}
 */
function parseReleaseVersion(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version.trim())
  if (match === null) return null
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  }
}

/**
 * Compare two release versions by semver precedence.
 * @param {string} left - version text.
 * @param {string} right - version text.
 * @returns {number} negative, zero, or positive when `left` sorts before,
 *   equal to, or after `right`; an unparseable pair compares with string order.
 */
function compareReleaseVersions(left, right) {
  const a = parseReleaseVersion(left)
  const b = parseReleaseVersion(right)
  if (a === null || b === null) return left.localeCompare(right)
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] - b.core[index]
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const count = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < count; index += 1) {
    const leftPart = a.prerelease[index]
    const rightPart = b.prerelease[index]
    if (leftPart === undefined) return -1
    if (rightPart === undefined) return 1
    if (leftPart === rightPart) continue
    const leftNumeric = /^\d+$/.test(leftPart)
    const rightNumeric = /^\d+$/.test(rightPart)
    if (leftNumeric && rightNumeric) {
      const difference = Number(leftPart) - Number(rightPart)
      if (difference !== 0) return difference
      continue
    }
    if (leftNumeric) return -1
    if (rightNumeric) return 1
    return leftPart.localeCompare(rightPart)
  }
  return 0
}

/**
 * The version the profile currently holds for one package.
 * @param {string} profileDir - absolute profile directory.
 * @param {string} packageName - npm package name.
 * @returns {string | null} installed version, or null when it is not installed.
 */
function installedPackageVersion(profileDir, packageName) {
  const manifest = readJsonFile(join(profileDir, 'node_modules', ...packageName.split('/'), 'package.json'))
  return typeof manifest?.version === 'string' && manifest.version !== '' ? manifest.version : null
}

/** Registry the latest lookups fall back to when no npm config names one. */
const DEFAULT_NPM_REGISTRY_BASE = 'https://registry.npmjs.org'

/** Per-lookup budget; the cache bounds how often a build pays it. */
const NPM_LATEST_TIMEOUT_MS = 15_000

/** How long one registry answer stays usable; a release inside the window lands on a later build. */
const NPM_LATEST_TTL_MS = 5 * 60_000

/** How long a failed lookup stays cached, so an offline build pays one timeout. */
const NPM_LATEST_FAILURE_TTL_MS = 60_000

/** Dist-tag that marks a wrapper's spec as tracking the current registry release. */
const LATEST_TAG = 'latest'

/**
 * Parse one `.npmrc` into its key/value pairs.
 *
 * Comments (`#`/`;`), blank lines and malformed lines are dropped, surrounding
 * quotes are stripped, and `${VAR}` references expand from the environment the
 * way npm resolves them. Auth lines (`//host/:_authToken=…`) are kept as
 * written but never read by this module.
 * @param {string} text - the file content.
 * @returns {Record<string, string>}
 */
export function parseNpmrc(text) {
  const config = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue
    const separator = line.indexOf('=')
    if (separator <= 0) continue
    const key = line.slice(0, separator).trim()
    let value = line.slice(separator + 1).trim()
    const quote = value[0]
    if (value.length >= 2 && (quote === '"' || quote === "'") && value.endsWith(quote)) {
      value = value.slice(1, -1)
    }
    value = value.replace(/\$\{([^}]+)\}/g, (_, name) => process.env[name] ?? '')
    if (key === '' || value === '') continue
    config[key] = value
  }
  return config
}

/** Read one `.npmrc`; an absent or unreadable file contributes no settings. */
function readNpmrc(path) {
  try {
    return parseNpmrc(readFileSync(path, 'utf8'))
  } catch {
    return {}
  }
}

/** Strip a registry URL's trailing slash. */
function trimSlash(url) {
  return url.endsWith('/') ? url.slice(0, -1) : url
}

/**
 * The registry one package installs from, resolved like pnpm resolves it.
 *
 * `dsh plugin add` runs pnpm inside the profile, so the settings come from the
 * profile's `.npmrc`, then the user's `~/.npmrc` (or `npm_config_userconfig`),
 * with `npm_config_registry` overriding the default key; a scope's
 * `@scope:registry` outranks the default key whatever source set it.
 * `DSH_PLUGIN_NPM_REGISTRY_BASE` overrides all of them, for fixtures and
 * private mirrors.
 * @param {string} packageName - npm package name, scoped names included.
 * @param {string} [profileDir] - profile directory whose `.npmrc` applies.
 * @returns {string} base URL without a trailing slash.
 */
export function registryFor(packageName, profileDir = '') {
  const explicit = (process.env.DSH_PLUGIN_NPM_REGISTRY_BASE ?? '').trim()
  if (explicit !== '') return trimSlash(explicit)
  const userConfig = (process.env.npm_config_userconfig ?? '').trim() || join(homedir(), '.npmrc')
  const config = {
    ...readNpmrc(userConfig),
    ...(profileDir === '' ? {} : readNpmrc(join(profileDir, '.npmrc'))),
  }
  if (packageName.startsWith('@')) {
    const scopeEnd = packageName.indexOf('/')
    const scope = scopeEnd === -1 ? packageName.slice(1) : packageName.slice(1, scopeEnd)
    const scoped = config[`@${scope}:registry`]
    if (scoped !== undefined) return trimSlash(scoped)
  }
  const envRegistry = (process.env.npm_config_registry ?? process.env.NPM_CONFIG_REGISTRY ?? '').trim()
  if (envRegistry !== '') return trimSlash(envRegistry)
  return trimSlash(config.registry ?? DEFAULT_NPM_REGISTRY_BASE)
}

/** Transport failure of this process's first lookup; later lookups fail fast. */
let registryFailure = null

/** Path of the registry-answer cache under one harness home. */
function latestCachePath(dshHome) {
  return join(dshHome, 'gui', 'npm-latest.json')
}

/**
 * Read one package's cached registry answer.
 *
 * The cache is keyed by the registry that answered, so switching mirrors
 * discards every entry. A successful answer lives {@link NPM_LATEST_TTL_MS}, a
 * failure {@link NPM_LATEST_FAILURE_TTL_MS}: one unreachable registry then
 * costs a build a single timeout instead of one per tracked package.
 * @param {string} dshHome - harness home whose `gui/` holds the cache.
 * @param {string} registry - registry base URL the lookup targets.
 * @param {string} packageName - npm package name.
 * @returns {{ version: string } | { error: string } | null} the cached answer,
 *   or null when there is none for this registry.
 */
function cachedLatestAnswer(dshHome, registry, packageName) {
  const document = readJsonFile(latestCachePath(dshHome))
  if (document === null || typeof document !== 'object') return null
  if (document.registry !== registry) return null
  const answers = document.answers
  if (answers === null || typeof answers !== 'object') return null
  const entry = answers[packageName]
  if (entry === null || typeof entry !== 'object' || typeof entry.at !== 'number') return null
  const ttl = typeof entry.version === 'string' ? NPM_LATEST_TTL_MS : NPM_LATEST_FAILURE_TTL_MS
  if (Date.now() - entry.at > ttl) return null
  if (typeof entry.version === 'string' && entry.version !== '') return { version: entry.version }
  if (typeof entry.error === 'string' && entry.error !== '') return { error: entry.error }
  return null
}

/** Record one registry answer, best-effort: the cache is a build accelerator. */
function cacheLatestAnswer(dshHome, registry, packageName, answer) {
  try {
    const path = latestCachePath(dshHome)
    const previous = readJsonFile(path)
    const answers = previous !== null && typeof previous === 'object' && previous.registry === registry
      && previous.answers !== null && typeof previous.answers === 'object'
      ? previous.answers
      : {}
    answers[packageName] = 'version' in answer
      ? { version: answer.version, at: Date.now() }
      : { error: answer.error, at: Date.now() }
    mkdirSync(join(dshHome, 'gui'), { recursive: true })
    writeFileSync(path, JSON.stringify({ registry, answers }, null, 2) + '\n')
  } catch {
    // A cache the install cannot write only costs the next lookup its round trip.
  }
}

/**
 * The version the registry publishes as `latest` for one package.
 *
 * Queries the package's `/<name>/latest` document — the endpoint the desktop
 * update checker also uses — and reads its `version`, which is the exact install
 * target behind a `<package>@latest` wrapper spec. Answers go through the
 * per-home cache; a caller that injects `fetchImpl` or `registryBase` bypasses
 * it.
 * @param {string} packageName - npm package name, scoped names included.
 * @param {{ fetchImpl?: typeof fetch, registryBase?: string, profileDir?: string,
 *   dshHome?: string }} [options] - overrides for tests and fixture registries;
 *   `profileDir` selects the profile's `.npmrc` and `dshHome` locates the cache.
 * @returns {Promise<{ version: string } | { error: string }>}
 */
export async function fetchLatestVersion(packageName, options = {}) {
  const injected = options.fetchImpl
  const fetchImpl = injected ?? globalThis.fetch
  const fixture = injected !== undefined || options.registryBase !== undefined
  const base = options.registryBase ?? registryFor(packageName, options.profileDir ?? '')
  const dshHome = options.dshHome ?? process.env.DSH_HOME ?? WEB_HOME
  if (!fixture) {
    const cached = cachedLatestAnswer(dshHome, base, packageName)
    if (cached !== null) return cached
  }
  // One unreachable registry costs one attempt per install process, not one per
  // tracked package.
  if (injected === undefined && registryFailure !== null) return { error: registryFailure }
  let answer
  try {
    const response = await fetchImpl(`${base}/${encodeURIComponent(packageName)}/latest`, {
      headers: {
        accept: 'application/json',
        'user-agent': 'dsh-gui-plugin-install',
      },
      signal: AbortSignal.timeout(NPM_LATEST_TIMEOUT_MS),
    })
    if (!response.ok) {
      await discardBody(response)
      answer = { error: `HTTP ${response.status}` }
    } else {
      let document
      try {
        document = await response.json()
      } catch {
        document = null
      }
      const version = document !== null && typeof document === 'object' && typeof document.version === 'string'
        ? document.version.trim()
        : ''
      answer = version === '' ? { error: 'the response carries no version' } : { version }
    }
  } catch (error) {
    answer = { error: error instanceof Error ? error.message : String(error) }
    if (injected === undefined) registryFailure = answer.error
  }
  if (!fixture) cacheLatestAnswer(dshHome, base, packageName, answer)
  return answer
}

/** Release a response body that is not going to be read. */
async function discardBody(response) {
  try {
    await response.body?.cancel()
  } catch {
    // An already consumed or locked body needs no release.
  }
}

/**
 * Resolve a wrapper's `<package>@latest` spec to the exact version the registry
 * publishes now.
 *
 * The install path never hands the tag to pnpm: an exact version keeps the
 * profile fast path meaningful, and pnpm's supply-chain release-age gate can
 * otherwise answer a dist-tag with an older release.
 * @param {string} packageSpec - the wrapper's spec, e.g. `dsh-pet@latest`.
 * @param {{ fetchImpl?: typeof fetch, registryBase?: string, profileDir?: string }}
 *   [options] - overrides for tests and fixture registries; `profileDir` picks
 *   the profile's `.npmrc` when no `registryBase` is given.
 * @returns {Promise<{ name: string, spec: string, version: string }
 *   | { name: string, spec: string, error: string }>} the exact spec, or the
 *   original spec plus the lookup failure.
 */
export async function resolveLatestSpec(packageSpec, options = {}) {
  const name = packageNameFromSpec(packageSpec)
  const answer = await fetchLatestVersion(name, options)
  if ('version' in answer) return { name, spec: `${name}@${answer.version}`, version: answer.version }
  return { name, spec: packageSpec, error: answer.error }
}

/**
 * The newest published version a `@latest` install may pick right now.
 *
 * pnpm's release-age window (`minimumReleaseAge`, 24 hours by default) refuses a
 * release younger than the window, so `@latest` really means "the newest
 * release outside the window". The registry's `latest` document does not carry
 * publish times, so this fetches the package's full document once and walks its
 * `time` map: the newest version at or below `latest` whose publish time is old
 * enough wins. A failed or partial answer falls back to the tag's own version,
 * which is what pnpm would then decide on.
 * @param {object} options - lookup options.
 * @param {string} options.packageName - npm package name.
 * @param {string} options.rawVersion - the `latest` tag's version.
 * @param {typeof fetch} [options.fetchImpl] - test/override fetch.
 * @param {string} [options.registryBase] - registry base; resolved from npm
 *   config when omitted.
 * @param {string} [options.profileDir] - profile whose `.npmrc` supplies the
 *   registry.
 * @returns {Promise<{ version: string, rawVersion: string, deferred: boolean,
 *   unavailable?: boolean }>} installable version and whether it trails the tag.
 */
async function fetchInstallableVersion(options) {
  const { packageName, rawVersion } = options
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const base = options.registryBase ?? registryFor(packageName, options.profileDir ?? '')
  try {
    const response = await fetchImpl(`${base}/${encodeURIComponent(packageName)}`, {
      headers: {
        accept: 'application/json',
        'user-agent': 'dsh-gui-plugin-install',
      },
      signal: AbortSignal.timeout(NPM_LATEST_TIMEOUT_MS),
    })
    if (!response.ok) {
      await discardBody(response)
      return { version: rawVersion, rawVersion, deferred: false, unavailable: true }
    }
    let document
    try {
      document = await response.json()
    } catch {
      return { version: rawVersion, rawVersion, deferred: false, unavailable: true }
    }
    const latest = typeof document?.['dist-tags']?.latest === 'string'
      ? document['dist-tags'].latest.trim()
      : rawVersion
    const time = document?.time !== null && typeof document?.time === 'object' ? document.time : {}
    const versions = document?.versions !== null && typeof document?.versions === 'object'
      ? Object.keys(document.versions)
      : []
    const cutoff = Date.now() - releaseAgeHours() * 3_600_000
    const installed = typeof options.installedVersion === 'string' && options.installedVersion !== ''
      ? options.installedVersion
      : null
    // Keeping the installed version is only safe when the window already covers
    // it: a release inside the window leaves the profile lockfile unacceptable
    // to every later `dsh plugin` command, which verifies that lockfile against
    // pnpm's own 24-hour policy. Such a version is resolved away below.
    if (installed !== null) {
      const installedAt = Date.parse(time[installed] ?? '')
      if (Number.isFinite(installedAt) && installedAt <= cutoff && compareReleaseVersions(installed, latest) >= 0) {
        return { version: installed, rawVersion: latest, deferred: false }
      }
    }
    let best = null
    for (const version of versions) {
      const publishedAt = Date.parse(time[version] ?? '')
      if (!Number.isFinite(publishedAt) || publishedAt > cutoff) continue
      if (compareReleaseVersions(version, latest) > 0) continue
      if (best === null || compareReleaseVersions(version, best) > 0) best = version
    }
    if (best === null) return { version: latest, rawVersion: latest, deferred: false }
    return { version: best, rawVersion: latest, deferred: best !== latest }
  } catch {
    return { version: rawVersion, rawVersion, deferred: false, unavailable: true }
  }
}

/**
 * Resolve a `<package>@latest` wrapper to both the tag's version and the
 * version an install may actually pick under the release-age window.
 *
 * The packument is always read, because the answer depends on publish times: an
 * installed version is kept only when the window already covers it, and a
 * version inside the window is replaced by the newest release the window allows.
 * @param {string} packageName - npm package name.
 * @param {{ fetchImpl?: typeof fetch, registryBase?: string, profileDir?: string,
 *   installedVersion?: string | null }} [options] - lookup overrides and the
 *   profile's installed version.
 * @returns {Promise<{ version: string, rawVersion: string, deferred: boolean,
 *   unavailable?: boolean } | { error: string }>} resolvable answer, or the
 *   tag lookup failure.
 */
export async function resolveInstallableSpec(packageName, options = {}) {
  const tag = await fetchLatestVersion(packageName, options)
  if (!('version' in tag)) return { error: tag.error }
  return fetchInstallableVersion({ ...options, packageName, rawVersion: tag.version })
}

/**
 * Grant one plugin version the profile's exact-version compatibility exemption.
 *
 * The app-boot admission gate reads a package's declared dsh requirements
 * against the running version — its `engines.dsh` range when present, else its
 * `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` peer ranges: a package whose range
 * excludes the running version is refused by `dsh plugin add` (exit 1) and its
 * bundle layer is skipped at boot. The exemption is the only
 * way to keep such a package mounted. It is keyed by exact package version and
 * exact runtime version, so a later harness upgrade invalidates it instead of
 * carrying the accepted risk forward. `--accept-risk` is the CLI contract for
 * that acknowledgement.
 * @param {string} dshHome - the harness home whose profile is written.
 * @param {string} profileDir - absolute profile directory.
 * @param {string} packageSpec - exact npm spec, e.g. `dsh-sidebar-qa@1.1.0`.
 * @param {string} reason - why this version is accepted despite its declared range.
 */
function grantVersionExemption(dshHome, profileDir, packageSpec, reason) {
  if (exactSpecVersion(packageSpec) === null) {
    throw new Error(`a version exemption needs an exact version, got ${packageSpec}`)
  }
  const version = profileDshVersion()
  pinProfileStore(profileDir)
  console.log(`\n==> accept the compatibility risk for ${packageSpec} on dsh ${version}`)
  console.log(`  ${reason}`)
  runPluginCommand(dshHome, ['plugin', '--profile', profileName, 'allow-version', packageSpec, '--dsh-version', version, '--accept-risk'])
}

/** The selected profile directory inside one harness home. */
function pluginProfileDir(dshHome) {
  return join(dshHome, 'profiles', profileName)
}

/** Whether two paths name the same directory (resolving links/junctions). */
function sameDirectory(left, right) {
  try {
    const a = realpathSync(left)
    const b = realpathSync(right)
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  } catch {
    return false
  }
}

/**
 * Whether a full reinstall was requested, disabling the up-to-date skip so every
 * package is installed again (`npm run rebuild`, `DSH_PLUGIN_REBUILD=1`).
 *
 * `DSH_PLUGIN_FORCE_INSTALL=1` counts too: it already means "install this even
 * though the pipeline would not", and it must not leave a stale package behind.
 * Note the reverse is not true — this switch never overrides a wrapper-declared
 * mask, which only `DSH_PLUGIN_FORCE_INSTALL=1` does (see skipInstall()).
 * @returns {boolean}
 */
export function reinstallRequested() {
  return process.env.DSH_PLUGIN_REBUILD === '1' || process.env.DSH_PLUGIN_FORCE_INSTALL === '1'
}

/**
 * Whether the mount (or bundle) state of an installed package is intact, derived
 * exactly like the install path derives it: a `dsh.bundle.patch` package must be
 * listed in the profile's `dsh.profile.bundles` and must not carry an
 * installer-owned legacy insert that the install path would drop (it would be a
 * duplicate loader entry id); any other package must have the insert row that
 * `mountEntry` looks for.
 *
 * `mountEntry`/`unmountLegacyEntry` treat an existing row as final, so checking
 * for the row here cannot lose an update the install path would have applied.
 * @param {string} profileDir - absolute path to the profile directory.
 * @param {object | null} profile - parsed profile `package.json`.
 * @param {string} installedName - package name as recorded in the profile.
 * @param {object} manifest - the installed package's manifest.
 * @param {{ id?: string, name?: string } | null} mount - explicit mount override.
 * @returns {boolean}
 */
function mountStateCurrent(profileDir, profile, installedName, manifest, mount, mountFile = null) {
  const mountId = String(mount?.id ?? manifest?.dsh?.gui?.mountId ?? installedName.replace(/^dsh-/, ''))
  const mountName = String(mount?.name ?? manifest?.name ?? installedName)
  if (mountFile !== null) {
    // A wrapper that mounts through a shell-only overlay keeps the profile patch
    // untouched, so its row is the state the install path maintains.
    const overlayText = existsSync(mountFile) ? readFileSync(mountFile, 'utf8') : ''
    return parseInsertRows(overlayText).some((row) => row.id === mountId)
  }
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const text = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
  if (manifest?.dsh?.bundle?.patch !== undefined) {
    const bundles = profile?.dsh?.profile?.bundles
    if (!Array.isArray(bundles) || !bundles.includes(installedName)) return false
    // Only a row `unmountLegacyEntry` would actually drop is a reason to install:
    // any other row shape (a hand-authored top-level entry, for instance) is left
    // alone by the install path, so it must not disable the fast path.
    return removeLegacyInsertBlocks(text, { id: mountId, name: mountName }).removed === 0
  }
  // Same predicate `mountEntry` uses to decide the row is already there.
  return parseInsertRows(text).some((row) => row.id === mountId)
}

/**
 * Whether the profile already holds the requested npm package at exactly this
 * version, so `dsh plugin add <spec>` would change nothing.
 *
 * Every part of the install that can go stale is re-checked, because the install
 * is what repairs it:
 *  - the recorded dependency must still be this exact version (a re-pin or a
 *    hand-edited profile installs again);
 *  - the installed manifest must be present at that version;
 *  - a foreign nested `node_modules` inside the package must be gone (the install
 *    path removes it — left in place, Node resolves stale peers from it);
 *  - the mount/bundle state must be intact (see mountStateCurrent()).
 *
 * Exported for the wrapper-level checks and ad-hoc verification.
 * @param {string} profileDir - absolute path to the profile directory.
 * @param {string} spec - the npm install spec used by the wrapper.
 * @param {{ id?: string, name?: string } | null} [mount] - explicit mount override.
 * @returns {boolean}
 */
export function npmPluginUpToDate(profileDir, spec, mount = null) {
  const version = exactSpecVersion(spec)
  if (version === null) return false
  const name = packageNameFromSpec(spec)
  const profile = readJsonFile(join(profileDir, 'package.json'))
  if (profile?.dependencies?.[name] !== version) return false
  const packageDir = join(profileDir, 'node_modules', ...name.split('/'))
  const installed = readJsonFile(join(packageDir, 'package.json'))
  if (installed === null || installed.version !== version) return false
  if (existsSync(join(packageDir, 'node_modules'))) return false
  return mountStateCurrent(profileDir, profile, name, installed, mount)
}

/**
 * Whether the profile already holds this package at any version, with its mount
 * state intact.
 *
 * The fallback when the registry cannot name the current release: an installed
 * package keeps the version it has instead of re-resolving the profile graph,
 * while a missing or unmounted package still goes through `dsh plugin add`.
 * @param {string} profileDir - absolute path to the profile directory.
 * @param {string} packageName - the npm package name.
 * @param {{ id?: string, name?: string } | null} mount - explicit mount override.
 * @returns {boolean}
 */
function installedAnyVersion(profileDir, packageName, mount) {
  const profile = readJsonFile(join(profileDir, 'package.json'))
  const packageDir = join(profileDir, 'node_modules', ...packageName.split('/'))
  const installed = readJsonFile(join(packageDir, 'package.json'))
  if (installed === null) return false
  if (existsSync(join(packageDir, 'node_modules'))) return false
  return mountStateCurrent(profileDir, profile, packageName, installed, mount)
}

/**
 * Whether the profile already records `link:<packageDir>` for this package and
 * the link resolves to that directory, so the `dsh plugin add` step would change
 * nothing. The package itself is still built by installPlugin: its sources are
 * not versioned by a spec, so only a rebuild proves them current.
 *
 * Exported alongside npmPluginUpToDate() so the wrapper-level checks and the
 * test suite can exercise both predicates.
 * @param {string} profileDir - absolute path to the profile directory.
 * @param {string} packageDir - absolute path to the plugin package.
 * @param {string} packageName - the package's manifest name.
 * @param {object} manifest - the package's manifest.
 * @param {{ id?: string, name?: string } | null} mount - explicit mount override.
 * @returns {boolean}
 */
export function linkDependencyUpToDate(profileDir, packageDir, packageName, manifest, mount, mountFile = null) {
  const profile = readJsonFile(join(profileDir, 'package.json'))
  if (profile?.dependencies?.[packageName] !== `link:${packageDir}`) return false
  // A checkout that moved leaves the previous location in the link: the resolve
  // check keeps `dsh plugin add` running until the link points here.
  if (!sameDirectory(join(profileDir, 'node_modules', ...packageName.split('/')), packageDir)) return false
  return mountStateCurrent(profileDir, profile, packageName, manifest, mount, mountFile)
}

/**
 * Registry of npm package names declared by the per-plugin install wrappers.
 * Written to `<DSH_HOME>/gui/npm-installs.json` — the desktop-shell update
 * checker (`src-tauri/src/update.rs`) reads it to tell npm-installed wrappers
 * apart from source/link installs and to verify that a new upstream tag
 * already has a matching npm publish before the dialog announces it.
 */
function npmInstallsPath(dshHome) {
  return join(dshHome, 'gui', 'npm-installs.json')
}

/**
 * Record one npm package name (best-effort; the registry is a runtime cache).
 *
 * Exported because the dsh runtime install (`harness.json` runtime `npm`) also
 * records the CLI package here: the desktop-shell update checker reads this file
 * to tell npm installs apart from source ones and to verify a new upstream tag
 * already has a matching npm publish.
 *
 * @param {string} dshHome - the harness home whose `gui/` holds the registry.
 * @param {string} packageName - the npm package name.
 */
export function recordNpmInstall(dshHome, packageName) {
  try {
    const path = npmInstallsPath(dshHome)
    let packages = []
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'))
      if (Array.isArray(parsed)) packages = parsed
    } catch {
      // missing or unparsable -> start fresh
    }
    if (!packages.includes(packageName)) {
      packages.push(packageName)
      packages.sort()
      mkdirSync(join(dshHome, 'gui'), { recursive: true })
      writeFileSync(path, JSON.stringify(packages, null, 2) + '\n')
    }
  } catch (error) {
    console.warn(`  could not record npm package '${packageName}' for the update checker: ${error.message}`)
  }
}

/**
 * Remove a foreign nested `node_modules` inside an installed npm package
 * directory. The published tarball never carries node_modules (npm excludes
 * it regardless of `files`), and the pinned hoisted linker does not create
 * nested virtual stores, so a `node_modules/` next to the package's own
 * `lib/` is always a stale leftover — e.g. a package that used to be a
 * `link:` source install whose submodule's dev `node_modules` (holding an
 * old private copy such as `@deepseek-ai/dsh-session@0.1.1-rc.1`) was copied
 * along. Left in place, Node resolves that stale copy ahead of the profile's
 * hoisted peers and the Loader fails at boot (`The requested module ... does
 * not provide an export named ...`). Removing it lets the package resolve the
 * profile's hoisted dependencies instead.
 * @param {string} profileDir - absolute path to the profile directory.
 * @param {string} packageName - the npm package name (may be scoped).
 */
function removeForeignNestedNodeModules(profileDir, packageName) {
  const packageDir = join(profileDir, 'node_modules', ...packageName.split('/'))
  // A `link:` install projects the package's own directory into the profile, so
  // a `node_modules` below it is the source tree's dependency tree. Removing it
  // would delete a directory this install does not own.
  if (isLinkPath(packageDir)) return
  const nested = join(packageDir, 'node_modules')
  if (!existsSync(nested)) return
  console.log(`  removing foreign nested node_modules in '${packageName}' (stale from a previous install)`)
  removeTree(nested)
}

/**
 * Install one plugin package from the npm registry into the repo-local web
 * profile (per plugins/README.md's 安装方式 section: plugins not marked as
 * source installs use `dsh plugin add <package>`).
 *
 * `dsh plugin add <spec>` forwards to pnpm add in the profile directory; when
 * the package declares `dsh.bundle.patch`, the CLI reconciles it into
 * `dsh.profile.bundles` automatically and the package mounts itself — no
 * manual cordis.patch.yml insert is written (that would double-mount it).
 * Without a bundle patch the entry is appended like installPlugin does
 * (explicit `mount` when given, else derived from the installed manifest).
 *
 * A `<package>@latest` spec is resolved to the registry's current version
 * before anything is written (see resolveLatestSpec), and that exact version is
 * what gets installed. When the lookup fails, an installed package keeps its
 * version and an absent one falls back to the tag, which pnpm resolves itself.
 *
 * When the resulting exact version is already installed and mounted, the whole
 * `dsh plugin add` is skipped: pnpm would re-resolve the profile graph for
 * nothing, which is what makes `npm run build` slow on an unchanged checkout.
 * `npm run rebuild` (`DSH_PLUGIN_REBUILD=1`) disables the fast path; so does
 * `DSH_PLUGIN_FORCE_INSTALL=1`. See npmPluginUpToDate().
 *
 * @param {{ id: string, packageSpec: string,
 *   mount?: { id: string, name: string, config?: object | null } | null,
 *   skip?: boolean | string | null,
 *   exempt?: string | null }} options
 *   - id: the plugin id (the `plugins/<id>/` wrapper directory name).
 *   - packageSpec: the npm install spec, e.g. `dsh-better-sidebar@1.2.0` for a
 *     fixed version or `dsh-better-sidebar@latest` to track the current
 *     registry release.
 *   - mount: explicit mount entry for packages without a bundle patch;
 *     `config` becomes the row's `config:` block (e.g. a browser-use
 *     provider's per-row settings).
 *   - exempt: the reason an incompatible exact version is accepted for this
 *     package. When given, its exact-version exemption is granted in the
 *     profile before the install (see grantVersionExemption), which is what
 *     lets the admission gate accept a package whose declared dsh requirement
 *     excludes the running runtime; the reason is echoed in the log.
 *   - skip: wrapper-declared default skip — `true` (unversioned skip) or a
 *     string reason. The wrapper owns WHAT is being skipped and WHY (e.g. a
 *     version incompatible with the pinned harness); the shared pipeline only
 *     enforces the mechanism: it still records the package for the update
 *     checker, honors `DSH_PLUGIN_SKIP` additions, and lets
 *     `DSH_PLUGIN_FORCE_INSTALL=1` override. See skipInstall().
 * @returns {Promise<void>}
 */
export async function installNpmPlugin({ id, packageSpec, mount = null, skip = null, exempt = null }) {
  const dshHome = process.env.DSH_HOME ?? WEB_HOME
  const name = packageNameFromSpec(packageSpec)
  // Record before the skip check: even a currently skipped package belongs to
  // this wrapper's npm set, so the update checker can notice when the tag's
  // npm publish finally lands (see skipInstall()).
  recordNpmInstall(dshHome, name)
  if (skipInstall(id, skip)) {
    const reason = typeof skip === 'string' ? skip : 'skipped by default from the wrapper'
    console.log(`  skipping '${id}' (${packageSpec}) — ${reason}; set DSH_PLUGIN_FORCE_INSTALL=1 to override`)
    return
  }
  const profileDir = pluginProfileDir(dshHome)

  const tracksLatest = specTag(packageSpec) === LATEST_TAG
  let installSpec = packageSpec
  /** Whether the install must leave pnpm's release-age gate in place. */
  let gateStaysOn = false
  if (tracksLatest) {
    // Every `<package>@latest` wrapper resolves the tag under the release-age
    // window, including one that carries a version exemption: the exemption
    // only records which exact version may run, and a release published inside
    // the window would enter the profile lockfile, which every later
    // `dsh plugin` command verifies against pnpm's own 24-hour policy.
    const installed = installedPackageVersion(profileDir, name)
    const resolved = await resolveInstallableSpec(name, { profileDir, installedVersion: installed })
    if (resolved.error !== undefined) {
      if (installedAnyVersion(profileDir, name, mount)) {
        console.log(`\n==> plugin '${id}' (${name}) — latest lookup failed (${resolved.error}); keeping the installed version`)
        return
      }
      console.log(`  latest lookup for ${name} failed (${resolved.error}); letting pnpm resolve ${packageSpec}`)
    } else {
      installSpec = `${name}@${resolved.version}`
      gateStaysOn = true
      if (resolved.deferred) {
        console.log(`  ${name}: latest is ${resolved.rawVersion}, still inside the ${releaseAgeHours()}h release-age window; installing ${resolved.version}`)
      } else {
        console.log(`  ${name}: the registry's latest tag is ${resolved.rawVersion}`)
      }
    }
  }

  if (exempt !== null) grantVersionExemption(dshHome, profileDir, installSpec, exempt)
  // Up-to-date fast path: `dsh plugin add` re-resolves the whole profile graph
  // (its own node + pnpm spawn) even when the exact version is already there, so
  // a `npm run build` over an unchanged profile pays tens of seconds for nothing.
  if (!reinstallRequested() && npmPluginUpToDate(profileDir, installSpec, mount)) {
    console.log(`\n==> plugin '${id}' (${installSpec}) is already installed at this version — skipping install`)
    console.log('  reinstall every plugin with "npm run rebuild" (or DSH_PLUGIN_REBUILD=1)')
    // Still (re)pin the store: the profile state itself is reused as-is.
    pinProfileStore(profileDir)
    return
  }
  console.log(`\n==> install plugin '${id}' (${installSpec} from npm)`)
  bootstrapPnpm()
  pinProfileStore(profileDir)
  // A version chosen under the release-age window is already old enough for
  // pnpm's gate, and leaving the gate on keeps the lockfile acceptable to the
  // plain `pnpm` commands run outside this pipeline (the desktop app's CLI
  // ships a pnpm whose default window is 24 hours).
  const addArgs = ['plugin', '--profile', profileName, 'add', installSpec]
  try {
    runPluginCommand(dshHome, addArgs, gateStaysOn ? { allowYoung: false } : {})
  } catch (error) {
    // A profile can already hold a release pnpm's window rejects: an earlier
    // build installed it while the gate was off, or the app's own package
    // operation did. With the gate on, that lockfile is refused before the
    // install rewrites it, so the command would fail on every later run.
    // Re-running once with the gate off lets pnpm rewrite the lockfile to the
    // window-allowed version chosen above; a genuine failure fails again.
    if (!gateStaysOn) throw error
    console.log('  the profile lockfile holds a release inside the release-age window — rewriting it with the gate off')
    runPluginCommand(dshHome, addArgs, { allowYoung: true })
  }
  removeForeignNestedNodeModules(profileDir, name)

  const manifestPath = join(profileDir, 'node_modules', ...name.split('/'), 'package.json')
  if (!existsSync(manifestPath)) {
    console.log(`installed plugin '${id}' into ${profileDir}`)
    return
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (manifest.dsh?.bundle?.patch !== undefined) {
    // A bundle patch plugin mounts itself: `dsh plugin add` already
    // reconciled it into dsh.profile.bundles.
    const mountId = String(mount?.id ?? manifest.dsh?.gui?.mountId ?? name.replace(/^dsh-/, ''))
    const mountName = String(mount?.name ?? manifest.name ?? name)
    unmountLegacyEntry(profileDir, { id: mountId, name: mountName })
    console.log(`  ${name} declares dsh.bundle.patch — it mounts through its bundle layer, no cordis.patch.yml insert added`)
    console.log(`installed plugin '${id}' into ${profileDir}`)
    return
  }
  const packageName = String(manifest.name ?? name)
  const mountId = String(mount?.id ?? manifest.dsh?.gui?.mountId ?? packageName.replace(/^dsh-/, ''))
  const mountName = String(mount?.name ?? packageName)
  mountEntry(profileDir, { id: mountId, name: mountName, config: mount?.config ?? null })
  console.log(`installed plugin '${id}' into ${profileDir}`)
}

/**
 * Install skip switch. The shared pipeline no longer hard-codes WHICH plugins
 * are skipped — each wrapper owns that decision and passes it as the `skip`
 * option to installNpmPlugin() (or installPlugin() when it gains the option):
 * adding a plugin id to a skipped set used to live here, which forced a
 * shared-file edit to mask or unmask any single plugin. The wrapper's `skip`
 * declares the default; this function only layers the generic overrides on
 * top:
 *
 *  - `DSH_PLUGIN_FORCE_INSTALL=1` always wins (forces even a defaulted skip,
 *    the documented restore path for an upstream that has since adapted);
 *  - otherwise the wrapper-declared default skip wins;
 *  - `DSH_PLUGIN_SKIP` (comma-separated plugin ids) additionally skips any
 *    listed id, whatever its wrapper declared.
 *
 * Keeps a version-incompatible plugin out of the profile without touching
 * shared code. The skip reason shown in installNpmPlugin() output comes from
 * the wrapper's `skip` string when given (see
 * docs/dsh-gui/harness-upgrade-build-failure.md).
 *
 * @param {string} id - the plugin wrapper id ('sidebar-qa', 'dsh-pet', ...).
 * @param {boolean | string | null} defaultSkip - the wrapper-declared default
 *   skip: `true` skips for an unversioned reason; a string is a truthy skip
 *   whose value is used as the human-readable reason.
 * @returns {boolean} whether the install should be skipped.
 */
export function skipInstall(id, defaultSkip = null) {
  if (process.env.DSH_PLUGIN_FORCE_INSTALL === '1') return false
  if (defaultSkip) return true
  // No wrapper-declared default: leave the decision to DSH_PLUGIN_SKIP alone
  // (a general opt-out for one-off installs / CI).
  const skipped = (process.env.DSH_PLUGIN_SKIP ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return skipped.includes(id)
}
