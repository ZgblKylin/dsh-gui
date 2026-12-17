#!/usr/bin/env node
/**
 * Legacy Computer Use retirement: removes the pre-`dsh-v0.3.0-rc.3` Computer
 * Use wrapper install from the selected profile on every platform.
 *
 * The retired `computer-use.mjs` wrapper installed two plain npm packages
 * (`@deepseek-ai/dsh-computer-use` and
 * `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native`) and mounted
 * them by hand as the `computer-use` / `computer-use-cua-driver-native` insert
 * rows. Since `dsh-v0.3.0-rc.3` Computer Use is a built-in plugin of the
 * `@deepseek-ai/dsh-web-app` bundle (`cua.patch.yml`), so those profile
 * artifacts are stale. They are also harmful:
 *
 *  - the old native provider depends on `@deepseek-ai/dsh-mcp-client@0.2.2-alpha.2`,
 *    which pnpm hoists to the profile root and shadows the runtime's
 *    `0.3.0-rc.3` copy; session creation then fails with
 *    `McpClient.McpClientHost is not a constructor`;
 *  - the old mount rows compete for the exclusive `computerUse` service with
 *    the built-in `cua-provider-registry`, so the cua chain does not activate.
 *
 * The script strips the two installer-owned insert blocks from the profile's
 * `cordis.patch.yml` (matching both id and package name, so user-authored
 * entries survive) and removes the two direct dependencies through
 * `dsh plugin ... remove`, letting pnpm prune the hoisted old packages and the
 * lockfile. It is idempotent: a profile with neither artifact is left
 * untouched.
 *
 * `DSH_PLUGIN_PROFILE` selects the profile (default `web`); the desktop build
 * passes `desktop` with the app's own CLI carrier, like every wrapper here.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  removeLegacyInsertBlocks,
  removeProfileDependencies,
  skipInstall,
} from '../../scripts/plugin-install.mjs'
import { WEB_HOME } from '../../scripts/toolchain.mjs'

/** Wrapper id: used for logs and the `DSH_PLUGIN_SKIP` opt-out. */
const ID = 'cua-legacy'

/** Direct dependencies installed by the retired `computer-use.mjs` wrapper. */
const LEGACY_PACKAGES = [
  '@deepseek-ai/dsh-computer-use',
  '@deepseek-ai/dsh-experimental-computer-use-cua-driver-native',
]

/** Manual insert rows written by the retired `computer-use.mjs` wrapper. */
const LEGACY_MOUNTS = [
  { id: 'computer-use', name: '@deepseek-ai/dsh-computer-use' },
  { id: 'computer-use-cua-driver-native', name: '@deepseek-ai/dsh-experimental-computer-use-cua-driver-native' },
]

const profile = (process.env.DSH_PLUGIN_PROFILE ?? 'web').trim() || 'web'
const dshHome = process.env.DSH_HOME ?? WEB_HOME
const profileDir = join(dshHome, 'profiles', profile)

/**
 * Strip the retired wrapper's manual mount rows from the profile patch layer.
 * @returns {number} how many insert blocks were removed.
 */
function removeLegacyMounts() {
  const patchPath = join(profileDir, 'cordis.patch.yml')
  if (!existsSync(patchPath)) return 0
  let text = readFileSync(patchPath, 'utf8')
  let removed = 0
  for (const mount of LEGACY_MOUNTS) {
    const result = removeLegacyInsertBlocks(text, mount)
    text = result.text
    removed += result.removed
  }
  if (removed > 0) writeFileSync(patchPath, text)
  return removed
}

if (skipInstall(ID)) {
  console.log(`  skipping '${ID}' — listed in DSH_PLUGIN_SKIP`)
} else if (!existsSync(join(profileDir, 'package.json'))) {
  console.log(`  ${ID}: profile ${profile} is not initialized at ${profileDir} — skipping`)
} else {
  console.log(`\n==> Retire legacy Computer Use wrapper install (${profile} profile)`)
  const mounts = removeLegacyMounts()
  const dependencies = removeProfileDependencies(LEGACY_PACKAGES, { dshHome })
  if (mounts === 0 && dependencies.length === 0) {
    console.log('  no legacy Computer Use wrapper entries remain')
  } else {
    if (mounts > 0) {
      console.log(`  removed ${mounts} legacy manual mount row(s) from cordis.patch.yml`)
    }
    if (dependencies.length > 0) {
      console.log(`  removed legacy profile dependencies: ${dependencies.join(', ')}`)
    }
  }
}
