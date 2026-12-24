#!/usr/bin/env node
/**
 * Retire the repository's former `dsh-auto-review-model` plugin from the
 * selected profile.
 *
 * `dsh-v0.4.0-alpha.1` lets Auto review choose its reviewer through the
 * built-in `auxiliary-model-auto-review` preference, so the custom
 * `llm/stream` override is obsolete. Profiles created by older builds still
 * carry the `link:` dependency, its `dsh.profile.bundles` entry and a
 * node_modules link. This script removes a stale profile-patch override for
 * the old entry, then removes the dependency through `dsh plugin ... remove`,
 * which also reconciles the bundle list and prunes the link, hoisted copy and
 * lockfile entry. It is idempotent and leaves profiles without the plugin
 * untouched.
 *
 * `DSH_PLUGIN_PROFILE` selects the profile (default `web`); the desktop build
 * passes `desktop` with the app's own CLI carrier, like every wrapper here.
 */

import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  removeLegacyInsertBlocks,
  removeLegacyOverrideBlocks,
  removeProfileDependencies,
  skipInstall,
} from '../../scripts/plugin-install.mjs'
import { removeTree } from '../../scripts/remove-tree.mjs'
import { WEB_HOME } from '../../scripts/toolchain.mjs'

/** Wrapper id: used for logs and the `DSH_PLUGIN_SKIP` opt-out. */
const ID = 'auto-review-legacy'

/** Retired in-tree package and its loader entry id. */
const RETIRED_PACKAGE = 'dsh-auto-review-model'
const RETIRED_ENTRY = 'auto-review-model'

const profile = (process.env.DSH_PLUGIN_PROFILE ?? 'web').trim() || 'web'
const dshHome = process.env.DSH_HOME ?? WEB_HOME
const profileDir = join(dshHome, 'profiles', profile)

/**
 * Strip profile-patch remnants that targeted the retired entry. The old
 * installer mounted through its bundle layer, so the settings form wrote a
 * top-level override; an older hand-written insert is removed too.
 * @returns {{ overrides: number, mounts: number }} removed block counts.
 */
function removeLegacyPatchEntries() {
  const patchPath = join(profileDir, 'cordis.patch.yml')
  if (!existsSync(patchPath)) return { overrides: 0, mounts: 0 }
  let text = readFileSync(patchPath, 'utf8')
  const override = removeLegacyOverrideBlocks(text, { id: RETIRED_ENTRY, name: RETIRED_PACKAGE })
  text = override.text
  const mount = removeLegacyInsertBlocks(text, { id: RETIRED_ENTRY, name: RETIRED_PACKAGE })
  text = mount.text
  if (override.removed + mount.removed > 0) writeFileSync(patchPath, text)
  return { overrides: override.removed, mounts: mount.removed }
}

/**
 * Remove the empty `node_modules/.ignored_<package>` residue pnpm can leave
 * after a linked dependency is unlinked.
 * @returns {boolean} whether the residue was removed.
 */
function removeIgnoredResidue() {
  const residue = join(profileDir, 'node_modules', `.ignored_${RETIRED_PACKAGE}`)
  if (lstatSync(residue, { throwIfNoEntry: false }) === undefined) return false
  removeTree(residue, { retries: 10, retryDelayMs: 200 })
  return lstatSync(residue, { throwIfNoEntry: false }) === undefined
}

/**
 * Remove the package's node_modules entry when pnpm left a link behind (for
 * example a dangling junction to the deleted in-tree source directory).
 * @returns {boolean} whether an entry was removed.
 */
function removeNodeModulesEntry() {
  const entry = join(profileDir, 'node_modules', RETIRED_PACKAGE)
  if (lstatSync(entry, { throwIfNoEntry: false }) === undefined) return false
  removeTree(entry, { retries: 10, retryDelayMs: 200 })
  return lstatSync(entry, { throwIfNoEntry: false }) === undefined
}

if (skipInstall(ID)) {
  console.log(`  skipping '${ID}' — listed in DSH_PLUGIN_SKIP`)
} else if (!existsSync(join(profileDir, 'package.json'))) {
  console.log(`  ${ID}: profile ${profile} is not initialized at ${profileDir} — skipping`)
} else {
  console.log(`\n==> Retire legacy Auto review model override plugin (${profile} profile)`)
  const { overrides, mounts } = removeLegacyPatchEntries()
  const dependencies = removeProfileDependencies([RETIRED_PACKAGE], { dshHome })
  const nodeModulesEntry = removeNodeModulesEntry()
  const residue = removeIgnoredResidue()
  if (overrides === 0 && mounts === 0 && dependencies.length === 0 && !nodeModulesEntry && !residue) {
    console.log('  no legacy Auto review model override entries remain')
  } else {
    if (overrides > 0) {
      console.log(`  removed ${overrides} legacy profile patch override(s) for '${RETIRED_ENTRY}'`)
    }
    if (mounts > 0) {
      console.log(`  removed ${mounts} legacy manual mount row(s) for '${RETIRED_ENTRY}'`)
    }
    if (dependencies.length > 0) {
      console.log(`  removed legacy profile dependency: ${dependencies.join(', ')}`)
    }
    if (nodeModulesEntry) {
      console.log(`  removed node_modules entry for '${RETIRED_PACKAGE}'`)
    }
    if (residue) {
      console.log(`  removed pnpm residue for '${RETIRED_PACKAGE}'`)
    }
  }
}
