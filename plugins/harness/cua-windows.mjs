#!/usr/bin/env node
/**
 * Computer Use on Windows: switch the official cua bundle on for the selected
 * profile.
 *
 * Computer Use is not a wrapper plugin: `dsh-v0.2.3-alpha.2` ships it as the
 * optional bundle `@deepseek-ai/dsh-cua-bundle`, and the plugin page's
 * "Computer Use" switch enables it by writing that name into the profile's
 * `dsh.profile.bundles`. The bundle's own patch mounts
 * `cua-provider-registry` (`@deepseek-ai/dsh-computer-use`), the platform
 * provider (`cua-windows` on this host) and `ui-cua` (tools plus the
 * `cuaAccess` service).
 *
 * ## The native helper
 *
 * The Windows provider starts `dsh-cua-windows.exe`, which
 * `@deepseek-ai/dsh-cua-windows` publishes at
 * `native/bin/win-<arch>/dsh-cua-windows.exe` (654 KB, .NET Framework build).
 * The packaged desktop app carries the same payload under
 * `resources/app.asar.unpacked/`, which `nativeExecutablePath` rewrites
 * `app.asar` to. The provider resolves that path from its own package root
 * whenever the `cua-windows` row sets no `config.helperPath`.
 *
 * A profile this wrapper installed before `0.2.3-alpha.4` carries such an
 * override, naming a helper compiled then from the pinned submodule with the
 * .NET 10 SDK; the current runtime starts the helper with arguments that build
 * does not accept. The script removes an override equal to
 * `<DSH_HOME>/cua/win-<arch>/dsh-cua-windows.exe` so the published payload takes
 * over, and keeps any other helper path an operator configured.
 *
 * ## Scope
 *
 * Windows only; other platforms log and return. The profile is selected by
 * `DSH_PLUGIN_PROFILE` (default `web`) and the desktop build re-runs this
 * script with `desktop`, whose profile is owned by the Electron application —
 * write there while that application is closed. Edits target
 * `$DSH_HOME/profiles/<profile>` only: the manifest's `dsh.profile.bundles` and
 * the `- id: cua-windows` entry of its `cordis.patch.yml`.
 *
 * Idempotent: a profile that already lists the bundle and carries no retired
 * override is left untouched.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { WEB_HOME } from '../../scripts/toolchain.mjs'

/** Wrapper id: the `plugins/<id>/` directory name, used for logs and skip checks. */
const ID = 'cua-windows'

/** The optional bundle the plugin page's Computer Use switch toggles. */
const BUNDLE = '@deepseek-ai/dsh-cua-bundle'

const PROFILE = (process.env.DSH_PLUGIN_PROFILE ?? 'web').trim() || 'web'
const PROFILE_DIR = join(WEB_HOME, 'profiles', PROFILE)
const ARCH = process.arch

/** Where the retired script build kept its helper; an override naming it is stale. */
const RETIRED_HELPER = join(WEB_HOME, 'cua', `win-${ARCH}`, 'dsh-cua-windows.exe')

/** Whether the shared pipeline's skip list excludes this wrapper. */
function skipped() {
  const raw = process.env.DSH_PLUGIN_SKIP ?? ''
  return raw
    .split(/[,;]/u)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .includes(ID)
}

/**
 * Add the cua bundle to the profile's bundle list, keeping every other entry.
 * @returns {'added' | 'present' | 'unavailable'} what the manifest looked like.
 */
function enableBundle() {
  const manifestPath = join(PROFILE_DIR, 'package.json')
  if (!existsSync(manifestPath)) return 'unavailable'
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const bundles = manifest?.dsh?.profile?.bundles
  if (!Array.isArray(bundles)) return 'unavailable'
  if (bundles.includes(BUNDLE)) return 'present'
  bundles.push(BUNDLE)
  writeFileSync(manifestPath, `${JSON.stringify(manifest, undefined, 2)}\n`)
  return 'added'
}

/**
 * Drop the `helperPath` override that named the retired local build.
 *
 * Only a value equal to {@link RETIRED_HELPER} is removed, so an operator's own
 * helper (another checkout, a WSL-staged copy) survives. The `cua-windows`
 * entry itself is removed when the override was its only key: an entry with an
 * empty body would otherwise fail the profile loader.
 * @returns {'retired' | 'absent' | 'missing' | 'kept'} how the patch layer
 *   reacted: `retired` when the override was removed, `absent` when the patch
 *   file does not exist, `missing` when no `cua-windows` entry was found.
 */
function retireHelperOverride() {
  const patchPath = join(PROFILE_DIR, 'cordis.patch.yml')
  if (!existsSync(patchPath)) return 'absent'
  const text = readFileSync(patchPath, 'utf8')
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/u)
  const start = lines.findIndex((entry) => entry.trim() === '- id: cua-windows')
  if (start === -1) return 'missing'
  let end = start + 1
  while (end < lines.length && !lines[end].startsWith('- ') && !lines[end].startsWith('#')) end += 1
  const block = lines.slice(start, end)
  const helperIndex = block.findIndex((entry) => /^\s+helperPath:/u.test(entry))
  if (helperIndex === -1) return 'kept'
  const value = block[helperIndex].slice(block[helperIndex].indexOf(':') + 1).trim().replace(/^['"]|['"]$/gu, '')
  if (value.replaceAll('/', '\\').toLowerCase() !== RETIRED_HELPER.replaceAll('/', '\\').toLowerCase()) return 'kept'
  block.splice(helperIndex, 1)
  // An `- id:` row whose only child was the removed override leaves an empty
  // entry, so drop the row too; a `config:` header left without keys goes with it.
  const body = block.slice(1).filter((entry) => entry.trim() !== '' && entry.trim() !== 'config:')
  const next = body.length === 0 ? [...lines.slice(0, start), ...lines.slice(end)] : [
    ...lines.slice(0, start), ...block, ...lines.slice(end),
  ]
  writeFileSync(patchPath, next.join(eol))
  return 'retired'
}

if (process.platform !== 'win32') {
  console.log(`  ${ID}: not Windows — the official cua bundle provides Computer Use on this platform`)
} else if (skipped()) {
  console.log(`  skipping '${ID}' — listed in DSH_PLUGIN_SKIP`)
} else if (!existsSync(join(PROFILE_DIR, 'package.json'))) {
  console.log(`  ${ID}: profile ${PROFILE} is not initialized at ${PROFILE_DIR} — skipping`)
} else {
  console.log(`\n==> Computer Use on Windows (${PROFILE} profile)`)
  const bundleState = enableBundle()
  const patchState = retireHelperOverride()
  console.log(`  helper: shipped by @deepseek-ai/dsh-cua-windows (native/bin/win-${ARCH})`)
  console.log(`  cua bundle: ${bundleState === 'added' ? `added ${BUNDLE}` : bundleState}`)
  console.log(`  helperPath override: ${
    patchState === 'retired'
      ? 'removed (it named the retired local build)'
      : patchState === 'kept'
        ? 'kept (it names a helper other than the retired local build)'
        : patchState
  }`)
  console.log('  restart the application for the profile change to take effect')
}
