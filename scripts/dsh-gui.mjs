#!/usr/bin/env node
/**
 * dsh-gui — cross-platform build/install/run commands for the desktop shell.
 *
 * One Node CLI so the same commands work on Windows, macOS, and Linux (WSL).
 * Every path resolves from the repository root regardless of the invoking cwd.
 *
 * Commands:
 *   setup    one-shot bootstrap: pinned pnpm -> dsh runtime (see below) ->
 *            entry exe (release unless --debug) -> plugins (each
 *            plugins/<id>/install.mjs) -> install agent presets -> install the
 *            global agent template (AGENTS.global_template.md -> .dsh/AGENTS.md,
 *            and global_template.agents/ -> .dsh/, missing files only — except
 *            the third-party docs/awesome-design-md reference subtree, which is
 *            replaced outright — after merging up a retired .dsh/.agents/ install)
 *   build    dsh runtime (unless --skip-harness) -> entry exe -> plugins (each
 *            plugins/<id>/install.mjs) -> install agent presets -> install the
 *            global agent template
 *   install  run every plugins/<id>/install.mjs (alias: plugins)
 *   rebuild  build with every skip disabled: the dsh runtime is reinstalled and
 *            every plugin is installed again even when the profile already has
 *            it at the pinned version (alias for `build --rebuild`)
 *   run      launch the entry exe detached; the invoking terminal returns at
 *            once and closing it never kills dsh-gui (or its dsh child)
 *   build-desktop
 *            compile the Electron desktop app from the pinned harness checkout
 *            under `<runtime-root>/.desktop/`, land the unpacked build in
 *            `<runtime-root>/desktop`, and compile the console-less shortcut
 *            shim to `<runtime-root>/dsh-gui-desktop.exe` (never part of `build`)
 *   desktop  launch the app `build-desktop` landed, detached
 *   shortcut create a Windows desktop shortcut to the entry exe (Windows only)
 *
 * The dsh runtime is selected by `harness.json` (environment overrides win;
 * see scripts/harness-runtime.mjs for the full contract):
 *   npm     install `@deepseek-ai/dsh@<version>` into `<runtime-root>/.harness/` from
 *           the registry and launch that CLI. Nothing under
 *           `deepseek-harness/` is compiled; the pinned submodule supplies the
 *           release tag the version is derived from.
 *   source  `pnpm install` + `pnpm run clean` + `pnpm run build` inside the
 *           `deepseek-harness` submodule and launch its built CLI. A build whose
 *           submodule revision already matches `.dsh/gui/harness-build.json` is
 *           skipped, so an unchanged pinned revision costs no rebuild.
 *
 * Flags (after the command):
 *   --debug          cargo debug build instead of release (release is default)
 *   --skip-harness   build: skip the dsh runtime install/build
 *   --skip-exe       skip the cargo build + exe copy (runtime/plugins only —
 *                    useful on Linux without Tauri system deps)
 *   --force-harness  clean-reinstall the dsh runtime even when it is current
 *                    (removes .harness/node_modules + lockfile, re-resolves
 *                    from the registry)
 *   --rebuild        no skips: --force-harness plus reinstalling every plugin
 *                    even when the profile already has it at the pinned version
 *                    (the plugins see DSH_PLUGIN_REBUILD=1; `npm run rebuild`)
 *   --force-source   build-desktop: delete and re-clone the desktop source
 *                    checkout instead of moving it onto the pinned revision
 *   --force-install  build-desktop: install the desktop source dependencies
 *                    again even when node_modules is complete
 *   --skip-shim      build-desktop: skip compiling the shortcut shim
 *   --skip-plugins   build-desktop: skip installing the plugins into the
 *                    desktop profile
 *   --plugins-only   build-desktop: only install the plugins into the desktop
 *                    profile (the app must already be landed)
 */

import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { removeLink, removeTree } from './remove-tree.mjs'
import {
  HARNESS_BUILD_STATE_FILE,
  HARNESS_NPM_PACKAGE,
  ensureHarnessProject,
  requireHarnessRuntime,
  resolveHarnessRuntime,
  submoduleRevision,
  submoduleVersion,
} from './harness-runtime.mjs'
import {
  BIN_NAME,
  ENTRY_EXE,
  GLOBAL_AGENTS_TEMPLATE,
  HARNESS,
  IS_WINDOWS,
  PLUGINS,
  ROOT,
  RUNTIME_ROOT,
  STORE,
  WEB_HOME,
  bootstrapPnpm,
  cargoToolchainEnv,
  copyTreeOverwrite,
  fillTreeFromTemplate,
  migrateLegacyAgentsHome,
  pnpm,
  repairLegacyAgentsReferences,
  resolveCargo,
  run,
} from './toolchain.mjs'
import { recordNpmInstall, reportIncompatiblePlugins } from './plugin-install.mjs'
import { resolveDownloadProxy } from './proxy-environment.mjs'
import { buildDesktop, runDesktop } from './desktop.mjs'
import { installWslWorkarounds } from '../plugins/harness/wsl-workarounds.mjs'

const SRC_TAURI = join(ROOT, 'src-tauri')
/**
 * Native host of the Quick Assistant overlay (`plugins/quick-assistant`): a
 * second binary of the Tauri crate that registers the global shortcut, owns the
 * frameless panel window and is started by the plugin's host half.
 */
const QUICK_ASSISTANT_BIN_NAME = IS_WINDOWS ? 'dsh-quick-assistant.exe' : 'dsh-quick-assistant'
/** Where the overlay host lands: the runtime root, beside the entry exe. */
const QUICK_ASSISTANT_EXE = join(RUNTIME_ROOT, QUICK_ASSISTANT_BIN_NAME)
/** Repository-root template deployed to `<DSH_HOME>/AGENTS.md` when missing. */
const AGENTS_FILE_TEMPLATE = join(ROOT, 'AGENTS.global_template.md')

/**
 * Connection-dialog controls owned by the `dsh-desktop-tabs` plugin and copied
 * into the shell's asset directory for the Tauri build.
 *
 * Both shells render the same two modules: the desktop plugin bundles them into
 * its browser half, the Tauri shell copies them verbatim (they are import-free
 * plain ESM) and `ui/index.html` loads them as a module bridge. The copies are
 * build artifacts (`.gitignore`d), so the plugin source stays the only one.
 */
const REMOTE_UI_ASSETS = [
  {
    source: join(PLUGINS, 'desktop-tabs', 'dsh-desktop-tabs', 'src', 'client', 'ui', 'connection-list.js'),
    target: join(SRC_TAURI, 'ui', 'dsh-connection-list.js'),
  },
  {
    source: join(PLUGINS, 'desktop-tabs', 'dsh-desktop-tabs', 'src', 'client', 'ui', 'connection-settings.js'),
    target: join(SRC_TAURI, 'ui', 'dsh-connection-settings.js'),
  },
]

/**
 * Copy the shared connection-dialog modules into `src-tauri/ui/`.
 *
 * Tauri embeds `ui/` at compile time (`frontendDist`), so this has to run
 * before cargo — a plain `cargo build` without it fails on the missing modules.
 */
function syncRemoteUiAssets() {
  for (const { source, target } of REMOTE_UI_ASSETS) {
    if (!existsSync(source)) {
      throw new Error(`missing shared connection UI module ${source} — the dsh-desktop-tabs plugin sources must be present`)
    }
    copyFileSync(source, target)
    console.log(`synced ${source} -> ${target}`)
  }
}

function step(name, fn) {
  console.log(`\n==> ${name}`)
  fn()
}

function harnessInstall(frozen) {
  step('Install harness dependencies (repo-local store)', () => {
    // CI=true skips the harness's dev-only lefthook git-hook setup, which
    // fails inside a submodule checkout.
    pnpm(['install', '--store-dir', STORE, ...(frozen ? ['--frozen-lockfile'] : [])], {
      cwd: HARNESS,
      env: { CI: 'true' },
    })
  })
}

function harnessClean() {
  step('Clean previous harness build outputs', () => {
    // The harness is a pinned submodule; stale ignored build output can
    // survive a revision switch (lib/ + node_modules of packages that no
    // longer exist) and break tsdown's workspace enumeration with missing
    // exports, so clean every build before rebuilding. CI=true is required:
    // the pre-run `verify-deps-before-run` install aborts with
    // ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY when it finds orphaned
    // modules without a TTY.
    pnpm(['run', 'clean'], { cwd: HARNESS, env: { CI: 'true' } })
  })
}

function harnessBuild() {
  harnessClean()
  step('Build harness (host lib + web dist)', () => {
    // CI=true keeps `verify-deps-before-run` from re-running the harness's
    // lefthook postinstall (in the nested `pnpm install` it spawns), which
    // fails inside the submodule checkout.
    pnpm(['run', 'build'], { cwd: HARNESS, env: { CI: 'true' } })
  })
}

/** Where a completed source build records the submodule revision it built. */
function harnessBuildStatePath() {
  const dshHome = process.env.DSH_HOME ?? WEB_HOME
  return join(dshHome, 'gui', HARNESS_BUILD_STATE_FILE)
}

/** @returns {{ runtime?: string, revision?: string, version?: string|null, builtAt?: string } | null} */
function readHarnessBuildState() {
  try {
    const state = JSON.parse(readFileSync(harnessBuildStatePath(), 'utf8'))
    return state !== null && typeof state === 'object' ? state : null
  } catch {
    return null
  }
}

/**
 * Whether the source runtime already matches the pinned submodule revision.
 *
 * The submodule revision is the only input that changes its build outputs, so
 * an unchanged revision reuses the existing `lib/` instead of paying the full
 * clean + tsc + tsdown rebuild. The CLI artifact check keeps a deleted or
 * partial build from being treated as current.
 * @returns {boolean}
 */
function harnessSourceCurrent() {
  const state = readHarnessBuildState()
  const revision = submoduleRevision(ROOT)
  if (state?.runtime !== 'source' || revision === null || state.revision !== revision) return false
  return existsSync(join(HARNESS, 'apps', 'cli', 'lib', 'bin.js'))
}

/** Build the pinned submodule, or reuse the build its revision already has. */
function harnessSourceRuntime(frozen, force) {
  if (!force && harnessSourceCurrent()) {
    const state = readHarnessBuildState()
    step('Reuse the existing harness build', () => {
      console.log(
        `submodule revision ${String(state?.revision).slice(0, 12)} unchanged since ${state?.builtAt ?? 'the last build'}`
        + ' — skipping install/clean/build (--force-harness or DSH_HARNESS_REBUILD=1 rebuilds anyway)',
      )
    })
    return
  }
  harnessInstall(frozen)
  harnessBuild()
  const revision = submoduleRevision(ROOT)
  mkdirSync(dirname(harnessBuildStatePath()), { recursive: true })
  writeFileSync(
    harnessBuildStatePath(),
    `${JSON.stringify({
      runtime: 'source',
      revision,
      version: submoduleVersion(ROOT),
      builtAt: new Date().toISOString(),
    }, null, 2)}\n`,
  )
}

/** Version of the npm-installed CLI in `installDir`, or null. */
function installedHarnessVersion(installDir) {
  const manifestPath = join(installDir, 'node_modules', ...HARNESS_NPM_PACKAGE.split('/'), 'package.json')
  try {
    const version = JSON.parse(readFileSync(manifestPath, 'utf8')).version
    return typeof version === 'string' && version !== '' ? version : null
  } catch {
    return null
  }
}

/**
 * Whether every installed `@deepseek-ai/dsh-*` package sits at `version`.
 *
 * The dsh family publishes as one release: the pinned runtime version appears in
 * `@deepseek-ai/dsh` and in every sibling package at the same version. An install
 * that mixed a new CLI with old family members (e.g. `pnpm add` reconciled an
 * existing lockfile against a bumped top-level package and left `dsh-sandbox` /
 * `dsh-attachment` on the previous release) fails at boot with import errors such
 * as `does not provide an export named ...`. `installedHarnessVersion` alone
 * cannot catch that — it only reads the top-level package — so the current check
 * treats a mixed tree as stale and reinstalls from a clean state.
 *
 * A missing install (no `node_modules`) is "consistent" by this predicate; the
 * caller combines it with `installedHarnessVersion` (null -> not current).
 * @param {string} installDir - absolute npm-mode install directory.
 * @param {string} version - the pinned runtime version.
 * @returns {boolean}
 */
function harnessFamilyConsistent(installDir, version) {
  const scope = join(installDir, 'node_modules', '@deepseek-ai')
  let entries
  try {
    entries = readdirSync(scope, { withFileTypes: true })
  } catch {
    return true
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('dsh-')) continue
    const manifestPath = join(scope, entry.name, 'package.json')
    try {
      const installed = JSON.parse(readFileSync(manifestPath, 'utf8')).version
      if (installed !== version) return false
    } catch {
      return false
    }
  }
  return true
}

/**
 * Delete the npm runtime's `node_modules` and lockfile so the next `pnpm add`
 * resolves the whole tree from the registry instead of reconciling the previous
 * install. A version change can otherwise leave a mixed dsh family tree: `pnpm
 * add` reconciles an existing lockfile, and even a deleted lockfile is rebuilt
 * from the present `node_modules` state. The repo-local pnpm store
 * (`<runtime-root>/.pnpm-store`) is shared, so a clean reinstall re-links most packages
 * and costs little.
 * @param {string} installDir - absolute npm-mode install directory.
 */
function cleanHarnessInstall(installDir) {
  for (const name of ['node_modules', 'pnpm-lock.yaml']) {
    removeTree(join(installDir, name))
  }
}

/**
 * Remove profile-local fallback links that resolve into the source tree.
 *
 * `<profile>/.dsh-module-fallback/node_modules` holds one link per package the
 * launcher projected while the source runtime was active. The launcher re-heals
 * the directory at every boot, but a link into `deepseek-harness/` would
 * outlive a switch to the npm runtime and resolve to an unbuilt source package,
 * so those links are removed when the npm runtime is installed. Only links
 * whose target sits inside the submodule are touched, and the shared
 * `<DSH_HOME>/profiles/node_modules` fallback is left to the launcher.
 * @param {string} dshHome - the harness home whose web profile is pruned.
 * @returns {number} removed link count.
 */
function pruneSourceFallbackLinks(dshHome) {
  const root = join(dshHome, 'profiles', 'web', '.dsh-module-fallback', 'node_modules')
  if (!existsSync(root)) return 0
  const sourcePrefix = HARNESS + sep
  let removed = 0
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const candidates = entry.name.startsWith('@')
      ? (() => {
          const scope = join(root, entry.name)
          try {
            return readdirSync(scope).map((name) => join(scope, name))
          } catch {
            return []
          }
        })()
      : [join(root, entry.name)]
    for (const candidate of candidates) {
      try {
        if (!lstatSync(candidate).isSymbolicLink()) continue
        const absolute = resolve(dirname(candidate), readlinkSync(candidate))
        if (!absolute.startsWith(sourcePrefix)) continue
        removeLink(candidate)
        removed += 1
      } catch {
        // A link that cannot be read is left for the launcher to heal.
      }
    }
  }
  return removed
}

/** Install the pinned dsh CLI from the registry and prune source-era links. */
function harnessNpmRuntime(runtime, force) {
  const installed = installedHarnessVersion(runtime.installDir)
  // A top-level version match is not enough: the dsh family must all sit on the
  // pinned version, or the CLI boots into import errors from stale siblings.
  const current = installed === runtime.version && harnessFamilyConsistent(runtime.installDir, runtime.version)
  step(`Install ${HARNESS_NPM_PACKAGE}@${runtime.version} (npm runtime, repo-local store)`, () => {
    ensureHarnessProject(runtime.installDir, STORE)
    if (!force && current) {
      console.log(`already installed: ${HARNESS_NPM_PACKAGE}@${installed}`)
      return
    }
    // Reinstalling is always a clean reinstall: reconcile-only `pnpm add` can
    // keep a mixed dsh family tree across a version bump (top-level package
    // upgraded, siblings left on the previous release). Deleting node_modules +
    // lockfile forces pnpm to resolve the whole tree from the registry.
    cleanHarnessInstall(runtime.installDir)
    pnpm(['add', `${HARNESS_NPM_PACKAGE}@${runtime.version}`], {
      cwd: runtime.installDir,
      env: { CI: 'true' },
    })
  })
  const cli = requireHarnessRuntime(ROOT)
  const after = installedHarnessVersion(runtime.installDir)
  if (after !== runtime.version) {
    throw new Error(`expected ${HARNESS_NPM_PACKAGE}@${runtime.version} in ${runtime.installDir}, found ${after ?? 'nothing'}`)
  }
  // A still-mixed family after a fresh resolve means the registry/mirror served
  // an inconsistent tree (e.g. stale metadata for the new release) — fail the
  // build now with a clear message instead of a boot-time import error.
  if (!harnessFamilyConsistent(runtime.installDir, runtime.version)) {
    throw new Error(
      `${HARNESS_NPM_PACKAGE}@${runtime.version} installed, but some @deepseek-ai/dsh-* packages resolved to a different version in ${runtime.installDir}`
      + ' — the registry/mirror may be serving stale metadata for this release; retry later or check npm publish state',
    )
  }
  if (!force && current) return
  step('Prune source-runtime module fallback links', () => {
    const removed = pruneSourceFallbackLinks(process.env.DSH_HOME ?? WEB_HOME)
    console.log(removed === 0 ? 'no source-tree fallback links to remove' : `removed ${removed} source-tree fallback link(s)`)
  })
  // The desktop-shell update checker reads this registry to tell npm installs
  // apart from source ones, and to verify a new tag has an npm publish before
  // announcing it.
  recordNpmInstall(process.env.DSH_HOME ?? WEB_HOME, HARNESS_NPM_PACKAGE)
  console.log(`dsh runtime installed: ${cli.bin} (cwd ${cli.cwd})`)
}

/**
 * Bring the configured dsh runtime up to date.
 *
 * `harness.json` selects the runtime; both paths end with an installed CLI at
 * `resolveHarnessRuntime(ROOT).bin`, which the shell, the plugin installer, and
 * `scripts/harness.mjs` all resolve the same way.
 */
function harnessRuntime(options) {
  const runtime = resolveHarnessRuntime(ROOT)
  const force = options.forceHarness || options.rebuild || process.env.DSH_HARNESS_REBUILD === '1'
  if (runtime.runtime === 'npm') harnessNpmRuntime(runtime, force)
  else harnessSourceRuntime(options.frozenHarness === true, force)
}

function buildExe(debug) {
  const profile = debug ? 'debug' : 'release'
  const cargoBinary = resolveCargo()
  const env = { ...process.env, ...cargoToolchainEnv(cargoBinary) }
  // The connection dialog shares its controls with the desktop plugin; the
  // copied modules are embedded into the exe by cargo, so sync them first.
  step('Sync shared connection UI', syncRemoteUiAssets)
  step(`Build entry exe (cargo build ${debug ? '--debug' : '--release'})`, () => {
    run(cargoBinary ?? 'cargo', ['build', ...(debug ? [] : ['--release'])], { cwd: SRC_TAURI, env })
  })
  const built = join(SRC_TAURI, 'target', profile, BIN_NAME)
  if (!existsSync(built)) throw new Error(`build did not produce ${built}`)
  step('Copy entry exe to the runtime root', () => {
    try {
      copyFileSync(built, ENTRY_EXE)
    } catch (error) {
      throw new Error(`could not copy ${built} to the runtime root (is dsh-gui running? close it first): ${error.message}`)
    }
  })
  // `cargo build` compiles every binary target of the crate, so the overlay host
  // is already built; it only has to land beside the entry exe for both desktop
  // shells to find it.
  const builtHelper = join(SRC_TAURI, 'target', profile, QUICK_ASSISTANT_BIN_NAME)
  if (!existsSync(builtHelper)) throw new Error(`build did not produce ${builtHelper}`)
  step('Copy the quick-assistant overlay host to the runtime root', () => {
    try {
      copyFileSync(builtHelper, QUICK_ASSISTANT_EXE)
    } catch (error) {
      throw new Error(`could not copy ${builtHelper} to the runtime root (is it running? close it first): ${error.message}`)
    }
  })
}

/**
 * Run every install script under plugins/.
 * Each `plugins/<id>/` directory is self-contained (`install.mjs`, plus the
 * source package when the wrapper is in-tree); plugin wrappers land in the web
 * profile (`.dsh/profiles/web/`), while wrappers such as `dsh-pet` and
 * `deep-whale` also write user-layer state beside their npm install. The CLI
 * delegates the work to the wrapper script, so adding one never touches this
 * CLI. Scripts run in directory-name order for a deterministic install
 * sequence.
 * @param {{ rebuild?: boolean }} [options] - `rebuild` re-installs every plugin
 *   even when the profile already has it at the pinned version (the wrappers
 *   read it as DSH_PLUGIN_REBUILD=1).
 */
function installPluginScripts(options = {}) {
  if (!existsSync(PLUGINS)) return
  const scripts = readdirSync(PLUGINS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(PLUGINS, entry.name, 'install.mjs'))
    .filter((path) => existsSync(path))
    .sort()
  if (scripts.length === 0) {
    console.log('No plugin install scripts under plugins/ — nothing to build or install.')
    return
  }
  // A retired in-tree plugin can leave a broken `link:` dependency behind;
  // running pnpm against that profile before the link is removed stalls on the
  // missing target. Retire it before the compatibility scan and every wrapper.
  const legacyAutoReview = join(PLUGINS, 'harness', 'auto-review-legacy.mjs')
  if (existsSync(legacyAutoReview)) {
    step('Retire legacy Auto review model override install', () => {
      run('node', [legacyAutoReview], {
        env: { DSH_HOME: WEB_HOME, DSH_PLUGIN_MIN_AGE: '0' },
      })
    })
  }
  // A harness upgrade can leave the profile with plugin versions whose declared
  // dsh range no longer covers the running release. The scan uses this runtime's
  // own evaluator and reports those packages without removing them: startup
  // disables and reports a row it rejects, and an unrelated `dsh plugin add`
  // keeps an unchanged installed dependency. A plugin this repository does not
  // own has no later step to reinstall it, so the report is the whole action.
  step('Report installed plugins the running dsh rejects', () => {
    reportIncompatiblePlugins()
  })
  step('Run plugin install scripts', () => {
    for (const script of scripts) {
      console.log(`--- ${script}`)
      // The same DSH_HOME pin the desktop shell and the preset installer use.
      // A rebuild additionally tells every wrapper to skip its up-to-date fast
      // path, so the whole plugin set is installed again. pnpm's release-age
      // gate is disabled for the build's own installs: the wrappers pin exact
      // releases and a repaired profile can hold entries that gate rejects
      // without a way to approve them non-interactively (see
      // `scripts/plugin-install.mjs`).
      run('node', [script], {
        env: {
          DSH_HOME: WEB_HOME,
          DSH_PLUGIN_MIN_AGE: '0',
          ...(options.rebuild ? { DSH_PLUGIN_REBUILD: '1' } : {}),
        },
      })
    }
  })
}

function plugins(options = {}) {
  bootstrapPnpm()
  if (options.rebuild) {
    console.log('rebuild: every plugin is installed again, even when the profile already has it at the pinned version.')
  }
  installPluginScripts(options)
  console.log('\nDone. Plugin install scripts ran against the runtime-root .dsh.')
  console.log('Restart dsh-gui for the composition and agent-preset roster to reload.')
}

/**
 * Install every agent preset under presets/ by running its own install
 * script. Each `presets/<id>/` directory is a self-contained preset package
 * (`install.mjs` plus the source it owns); the build delegates installation to
 * the preset's script, so a preset owns how it lands. Since harness
 * dsh-v0.1.7-rc.2 a preset is an `@deepseek-ai/dsh-agent-preset` declaration
 * row in the profile patch, not a `.dsh/.agent-presets/<id>/` directory (see
 * `presets/README.md`), and adding one never touches this CLI. Scripts run in
 * directory-name order for a deterministic install sequence.
 */
function installPresets() {
  const dir = join(ROOT, 'presets')
  if (!existsSync(dir)) return
  const scripts = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(dir, entry.name, 'install.mjs'))
    .filter((path) => existsSync(path))
    .sort()
  if (scripts.length === 0) {
    console.log('No agent presets under presets/ — nothing to install.')
    return
  }
  step('Install agent presets into the harness home', () => {
    for (const script of scripts) {
      console.log(`--- ${script}`)
      // The same DSH_HOME pin the desktop shell and the plugin installer use.
      run('node', [script], { env: { DSH_HOME: WEB_HOME } })
    }
  })
}

/**
 * Install the global agent-config template into the harness home.
 *
 * Two artefacts are deployed straight into `<DSH_HOME>/`, and both are only
 * ever filled in when missing — an installed file that already exists is never
 * rewritten, so an edit a user made to an installed copy survives every later
 * build:
 *
 * - `<DSH_HOME>/AGENTS.md` from `AGENTS.global_template.md` at the repository
 *   root: the harness home's user-global instruction file, which the
 *   agent-instructions provider (`@deepseek-ai/dsh-agent-instructions`) reads
 *   for every session of this installation.
 * - the `global_template.agents/` tree into `<DSH_HOME>/` itself (`docs/`,
 *   `skills/`, ...): the always-loaded reference docs and the user-level
 *   skills, which the filesystem skill provider
 *   (`@deepseek-ai/dsh-skill-filesystem`) scans at `<DSH_HOME>/docs` /
 *   `<DSH_HOME>/skills` in every workspace.
 *
 * The one exception to the no-overwrite rule is the third-party
 * `docs/awesome-design-md` reference submodule: it is read-only content owned
 * by upstream, so each build replaces `<DSH_HOME>/docs/awesome-design-md/`
 * with the submodule's `design-md/` directory (no repo metadata, no stale
 * files from an older upstream revision).
 *
 * An installation made before the template moved into the harness home keeps
 * its copy under `<DSH_HOME>/.agents/`, which no provider scans any more once
 * the shell sets no `DSH_AGENTS_HOME`. Merge that tree up into `<DSH_HOME>/`
 * first, and repair the retired path references an already-installed
 * `AGENTS.md` still carries — the one edit the no-overwrite rule cannot leave
 * alone, because those references point at a directory that is gone.
 *
 * Update `AGENTS.global_template.md` / `global_template.agents/` for content
 * that should change.
 */
function installGlobalTemplate() {
  const target = WEB_HOME
  let written = 0
  let repaired = 0
  step('Install the global agent template into the harness home', () => {
    mkdirSync(target, { recursive: true })
    const migration = migrateLegacyAgentsHome(target)
    if (migration.merged > 0) {
      console.log(`Merged ${migration.merged} file(s) from the retired .dsh/.agents layout into .dsh/.`)
    }
    if (migration.removed) {
      console.log('Removed the retired .dsh/.agents tree — every file it held now lives under .dsh/.')
    } else if (migration.kept.length > 0) {
      console.log(`Kept .dsh/.agents: ${migration.kept.length} file(s) exist only there (${migration.kept.join(', ')}).`)
    }
    const agentsFile = join(target, 'AGENTS.md')
    if (existsSync(agentsFile)) {
      repaired = repairLegacyAgentsReferences(agentsFile)
      console.log(
        repaired > 0
          ? `Repaired ${repaired} retired .agents/ reference(s) in AGENTS.md; every other edit left untouched.`
          : 'AGENTS.md already installed — left untouched.',
      )
    } else if (existsSync(AGENTS_FILE_TEMPLATE)) {
      copyFileSync(AGENTS_FILE_TEMPLATE, agentsFile)
      written += 1
    } else {
      console.log('No AGENTS.global_template.md at the repo root — skipping .dsh/AGENTS.md.')
    }
    if (!existsSync(GLOBAL_AGENTS_TEMPLATE)) {
      console.log('No global_template.agents/ — skipping the global agents tree.')
    } else {
      // The docs reference set is a third-party read-only submodule deployed
      // by its own rule: only the submodule's `design-md/` content lands in
      // `<DSH_HOME>/docs/awesome-design-md/`, and every build replaces that
      // directory so upstream revisions are picked up (the generic no-overwrite
      // fill skips the checkout — its root README, LICENSE, .github/ and .git
      // are repo metadata, not reference docs).
      written += fillTreeFromTemplate(GLOBAL_AGENTS_TEMPLATE, target, {
        skip: [join('docs', 'awesome-design-md')],
      })
      const designSource = join(
        GLOBAL_AGENTS_TEMPLATE,
        'docs',
        'awesome-design-md',
        'design-md',
      )
      if (existsSync(designSource)) {
        written += copyTreeOverwrite(designSource, join(target, 'docs', 'awesome-design-md'))
      }
    }
  })
  console.log(
    `Installed the global agent template into ${target} (${written} new file(s); existing files kept` +
      `${repaired > 0 ? `; ${repaired} retired reference(s) repaired` : ''}; the awesome-design-md reference set replaced).`,
  )
}

/**
 * Install the WSL-only skills and AGENTS.md sections after the global agent
 * template, and highlight a missing computer-use virtual desktop in the
 * terminal so the user can install it from a later dsh session.
 */
function installWslAgentExtras() {
  const result = installWslWorkarounds({ dshHome: WEB_HOME })
  if (result.skipped) return
  for (const message of result.messages) console.log(message)
  if (result.warning === null) return
  const banner = ['', '='.repeat(72), result.warning, '='.repeat(72), ''].join('\n')
  console.log(process.stdout.isTTY === true ? `\x1b[1;33m${banner}\x1b[0m` : banner)
}

/**
 * Render the web profile's composition as a build-time smoke check.
 *
 * `--profile web --dump-config` loads every loader entry and the profile's
 * bundles, so it surfaces exactly the failures the shell would hit at boot —
 * missing plugins, duplicate loader entry ids, and import errors from a mixed
 * dsh family tree — while the build is still on the machine that can fix it.
 * The verification worktree (`<repository root>/.staging/dsh-gui`, checked out
 * on the `staging/verify` work branch) runs the same command as its acceptance
 * gate; the working repo now fails the build on it instead of handing a broken
 * harness to the next launch.
 */
function smokeComposition() {
  if (!existsSync(join(WEB_HOME, 'profiles', 'web'))) {
    console.log('No web profile installed yet — skipping composition smoke check.')
    return
  }
  const cli = requireHarnessRuntime(ROOT)
  step(`Smoke-check the web profile composition (${cli.bin})`, () => {
    run('node', [cli.bin, '--profile', 'web', '--dump-config'], { env: { DSH_HOME: WEB_HOME } })
  })
  console.log('Composition smoke check passed.')
}

function setup(options) {
  bootstrapPnpm()
  harnessRuntime({ ...options, frozenHarness: true })
  if (!options.skipExe) buildExe(options.debug)
  plugins(options)
  installPresets()
  installGlobalTemplate()
  installWslAgentExtras()
  smokeComposition()
  console.log('\nDone. Entry exe at the runtime root; dsh runtime, plugins, agent presets, and the global agent template installed.')
}

function build(options) {
  bootstrapPnpm()
  if (!options.skipHarness) harnessRuntime(options)
  if (!options.skipExe) buildExe(options.debug)
  plugins(options)
  installPresets()
  installGlobalTemplate()
  installWslAgentExtras()
  smokeComposition()
  console.log('\nDone. Entry exe at the runtime root; dsh runtime, plugins, agent presets, and the global agent template installed.')
}

/** Launch the entry exe detached so the invoking terminal returns at once. */
function runApp() {
  const candidates = [
    ENTRY_EXE,
    join(ROOT, BIN_NAME),
    join(SRC_TAURI, 'target', 'release', BIN_NAME),
    join(SRC_TAURI, 'target', 'debug', BIN_NAME),
  ]
  const exe = candidates.find(existsSync)
  if (!exe) throw new Error(`entry exe not found (looked at ${candidates.join(', ')}) — run "npm run setup" first`)
  const child = spawn(exe, [], {
    cwd: RUNTIME_ROOT,
    env: { ...process.env, DSH_HOME: WEB_HOME, DSH_GUI_ROOT: ROOT },
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  child.unref()
  console.log(`launched ${exe}`)
}

/** Create a Windows shortcut (.lnk) to the entry exe. */
function makeShortcut(outputPath) {
  if (!IS_WINDOWS) throw new Error('shortcut creates a .lnk via WScript.Shell and is Windows-only')
  const candidates = [
    ENTRY_EXE,
    join(ROOT, BIN_NAME),
    join(SRC_TAURI, 'target', 'release', BIN_NAME),
    join(SRC_TAURI, 'target', 'debug', BIN_NAME),
  ]
  const exe = candidates.find(existsSync)
  if (!exe) throw new Error(`entry exe not found (looked at ${candidates.join(', ')}) — run "npm run setup" first`)
  const target = outputPath || join(process.env.USERPROFILE ?? '', 'Desktop', 'DeepSeek Harness.lnk')
  const ps = (s) => s.replace(/'/g, "''")
  const script = [
    `$s = New-Object -ComObject WScript.Shell`,
    `$l = $s.CreateShortcut('${ps(target)}')`,
    `$l.TargetPath = '${ps(exe)}'`,
    `$l.WorkingDirectory = '${ps(RUNTIME_ROOT)}'`,
    `$l.Description = 'DeepSeek Harness (self-hosted webview)'`,
    `$l.IconLocation = '${ps(exe)},0'`,
    `$l.Save()`,
  ].join('; ')
  run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script])
  console.log(`Created shortcut: ${target}`)
}

function help() {
  console.log(`dsh-gui — build, install, and run the desktop shell.

Usage:
  node scripts/dsh-gui.mjs <command> [flags]
  npm run <command> -- [flags]        (from the repository root)

Commands:
  setup       one-shot bootstrap: pinned pnpm -> dsh runtime (harness.json) ->
              entry exe (release unless --debug) -> plugins (each
              plugins/<id>/install.mjs) -> agent presets (each
              presets/<id>/install.mjs) -> global agent template
              (AGENTS.global_template.md -> .dsh/AGENTS.md, and
              global_template.agents/ -> .dsh/, missing files only — except
              the docs/awesome-design-md reference subtree, which is replaced —
              after merging up a retired .dsh/.agents/ install)
  build       dsh runtime (unless --skip-harness) -> entry exe -> plugins
              (each plugins/<id>/install.mjs) -> agent presets ->
              global agent template
  install     run every plugins/*/install.mjs (alias: plugins)
  rebuild     build with every skip disabled: the dsh runtime is reinstalled and
              every plugin is installed again even when the profile already has
              it at the pinned version (same as build --rebuild)
  run         launch the entry exe detached; the terminal returns immediately
  build-desktop  compile the Electron desktop app from the pinned harness
              checkout into <runtime-root>/desktop, and the console-less
              shortcut shim <runtime-root>/dsh-gui-desktop.exe, then install
              the plugins/ set into the desktop profile (not part of build)
  desktop     launch the app build-desktop landed, detached
  shortcut    create a Windows desktop shortcut (Windows only)
  help        show this help

Desktop:
  build-desktop clones the pinned submodule into <runtime-root>/.desktop/source
  (a full checkout, detached at the submodule revision) and builds there, so the
  repository root stays free of build products. Electron and electron-builder
  download from a mirror derived from the configured npm registry when that
  registry also mirrors release assets (npmmirror, taobao); ELECTRON_MIRROR and
  ELECTRON_BUILDER_BINARIES_MIRROR (or the electron_mirror /
  electron_builder_binaries_mirror npm config keys) override it, and an empty
  value restores the official GitHub release hosts. The Electron and
  electron-builder caches land in <runtime-root>/.cache. It ends by compiling the
  shim (<runtime-root>/dsh-gui-desktop.exe), which is "npm run desktop" without a
  console window, and by running every plugins/*/install.mjs again against the
  desktop profile (<runtime-root>/.dsh/profiles/desktop), which the desktop app's
  own CLI manages. desktop launches with DSH_HOME at the runtime-root .dsh, so the
  desktop profile sits beside the web one. The locked primary-runtime assets
  (packaged Node, Python and wheels) are prefetched the same way, under the
  mirror's /-/binary/ tree, into the packaging chain's SHA-256 cache, so that
  stage reads the cache instead of the official nodejs.org and GitHub hosts;
  DSH_PRIMARY_RUNTIME_MIRROR and DSH_PRIMARY_RUNTIME_PYPI_MIRROR (or the
  dsh_primary_runtime_mirror / dsh_primary_runtime_pypi_mirror npm config keys)
  override each source and an empty value restores the official hosts. Run these
  in a session that permits git's local transport, cargo, and electron-builder
  (not a strict sandbox).

Runtime:
  harness.json selects the dsh runtime. "npm" installs @deepseek-ai/dsh@<version>
  into .harness/ from the registry and launches that CLI; "source" builds the
  deepseek-harness submodule and launches its built CLI. Environment overrides:
  DSH_HARNESS_RUNTIME, DSH_HARNESS_VERSION, DSH_HARNESS_INSTALL_DIR,
  DSH_HARNESS_BIN, DSH_HARNESS_REBUILD=1.

Flags:
  --debug          cargo debug build instead of release (release is default)
  --skip-harness   build: skip the dsh runtime install/build
  --skip-exe       skip the cargo build + exe copy (runtime/plugins only)
  --force-harness  clean-reinstall the dsh runtime even when it is current
                   (removes .harness/node_modules + lockfile, re-resolves
                   from the registry)
  --rebuild        no skips: --force-harness plus reinstalling every plugin
                   (the wrappers see DSH_PLUGIN_REBUILD=1); same as the
                   "rebuild" command
  --force-source   build-desktop: delete and re-clone the source checkout
  --force-install  build-desktop: reinstall the source dependencies
  --skip-shim      build-desktop: skip the shortcut shim (dsh-gui-desktop.exe)
  --skip-plugins   build-desktop: skip installing the plugins into the desktop
                   profile
  --plugins-only   build-desktop: only install the plugins into the desktop
                   profile (requires the landed app)

build reuses what is already current: an installed dsh runtime at the pinned
version, and every plugin whose exact pinned version (or link: dependency and
mount) the profile already holds. Use "npm run rebuild" after changing plugin
sources, masks, or profile state by hand.

Build also smoke-checks the web profile composition (--profile web
--dump-config) after plugins install, so loader/bundle failures surface at
build time instead of at the next launch.

Examples:
  npm run setup
  npm run build -- --debug
  npm run build -- --skip-harness
  npm run build -- --skip-exe
  npm run build -- --force-harness
  npm run rebuild
  npm run build:exe        (alias for build --skip-harness)
  npm run build:webui      (alias for build --skip-exe; runtime/plugins only, no desktop exe)
  npm run build:desktop
  npm run build:desktop -- --plugins-only
  npm run build:desktop-plugins  (alias for build-desktop --plugins-only)
  npm run desktop
  npm run install:plugins
  npm start
  npm run shortcut -- "D:\\x.lnk"`)
}

/** Commands with network steps that must honor the host's proxy; the others neither install nor download. */
const PROXY_COMMANDS = new Set(['setup', 'build', 'rebuild', 'install', 'plugins', 'build-desktop'])

/**
 * Switch the chain's Node downloads to the proxy this host configures.
 *
 * Electron's installer, `@electron/get` and the packaging chain's primary-runtime
 * downloads use Node's global `fetch`, which ignores npm's `proxy` configuration
 * and the proxy variables unless `NODE_USE_ENV_PROXY=1` selects its
 * environment-proxy agent — without that switch a configured proxy stays bypassed
 * and those downloads go direct. A proxy exported in the environment wins; a host
 * that exports none takes the Windows system settings.
 */
function enableDownloadProxy() {
  step('Resolve the download proxy', () => {
    const resolved = resolveDownloadProxy()
    if (resolved.source === 'none') {
      console.log(`no download proxy (${resolved.reason}) — Node downloads go direct`)
      return
    }
    Object.assign(process.env, resolved.env)
    const origin = resolved.source === 'environment' ? `$${resolved.name}` : 'Windows system settings'
    console.log(`download proxy: ${resolved.proxy} (${origin})`)
    console.log('NODE_USE_ENV_PROXY=1 — Node fetch now honors that proxy')
  })
}

function main() {
  const argv = process.argv.slice(2)
  const command = argv.find((arg) => !arg.startsWith('-')) ?? 'help'
  const flags = new Set(argv.filter((arg) => arg.startsWith('-')))
  const options = {
    debug: flags.has('--debug'),
    skipHarness: flags.has('--skip-harness'),
    skipExe: flags.has('--skip-exe'),
    forceHarness: flags.has('--force-harness'),
    rebuild: flags.has('--rebuild'),
    forceSource: flags.has('--force-source'),
    forceInstall: flags.has('--force-install'),
    skipShim: flags.has('--skip-shim'),
    skipPlugins: flags.has('--skip-plugins'),
    pluginsOnly: flags.has('--plugins-only'),
  }
  if (PROXY_COMMANDS.has(command)) enableDownloadProxy()
  switch (command) {
    case 'setup': setup(options); break
    case 'build': build(options); break
    case 'rebuild': build({ ...options, rebuild: true }); break
    case 'install':
    case 'plugins': plugins(options); break
    case 'run': runApp(); break
    case 'build-desktop': buildDesktop(options); break
    case 'desktop': runDesktop(); break
    case 'shortcut': makeShortcut(argv[argv.indexOf('shortcut') + 1] ?? ''); break
    case 'help':
    case '--help':
    case '-h': help(); break
    default:
      console.error(`unknown command: ${command}`)
      help()
      process.exitCode = 1
  }
}

try {
  main()
} catch (error) {
  console.error(`\n[error] ${error.message}`)
  process.exit(1)
}
