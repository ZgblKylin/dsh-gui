#!/usr/bin/env node
/**
 * Computer Use on Windows: keep the built-in Computer Use plugin enabled for
 * the selected profile.
 *
 * Since `dsh-v0.3.0-rc.2` Computer Use is a built-in plugin. The
 * `@deepseek-ai/dsh-web-app` bundle ships a `cua.patch.yml` layer that mounts
 * the `ui-cua` row (`@deepseek-ai/dsh-cua`) and a `cua-runtime` group
 * (`cua-provider-registry` = `@deepseek-ai/dsh-computer-use`, the platform
 * provider `cua-windows` on this host, `frame-forwarding`, `app-cast` and
 * `cua-animations`), all gated by the `cuaEnabled` capability. The plugin
 * page's built-in "Computer Use" switch writes `ui-cua.enabled` in the
 * profile's `cordis.patch.yml`; `enabled` defaults to false.
 *
 * This wrapper turns that switch on: it writes or updates the top-level
 * `- id: ui-cua` override so its `config.enabled` is `true`, keeping every
 * other key the operator configured (for example `blockSystemInput`). It also
 * retires the earlier selection mechanism: `@deepseek-ai/dsh-cua-bundle` is no
 * longer part of the installation, so a profile that still lists it in
 * `dsh.profile.bundles` or `dependencies` is migrated to the same
 * `ui-cua.enabled: true` state (the runtime performs the same migration at
 * boot).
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
 * `$DSH_HOME/profiles/<profile>` only: the manifest's `dsh.profile.bundles` /
 * `dependencies` (drop the retired bundle name) and the `- id: ui-cua` entry of
 * its `cordis.patch.yml` (plus the retired `cua-windows` helperPath override).
 *
 * Idempotent: a profile that no longer lists the retired bundle and whose
 * `ui-cua` override already carries `enabled: true` is left untouched.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { WEB_HOME } from '../../scripts/toolchain.mjs'

/** Wrapper id: the `plugins/<id>/` directory name, used for logs and skip checks. */
const ID = 'cua-windows'

/** The optional bundle that selected Computer Use before it became a built-in plugin. */
const RETIRED_BUNDLE = '@deepseek-ai/dsh-cua-bundle'

const PROFILE = (process.env.DSH_PLUGIN_PROFILE ?? 'web').trim() || 'web'
const PROFILE_DIR = join(WEB_HOME, 'profiles', PROFILE)
const ARCH = process.arch

/** Where the retired script build kept its helper; an override naming it is stale. */
const RETIRED_HELPER = join(WEB_HOME, 'cua', `win-${ARCH}`, 'dsh-cua-windows.exe')

/** The override row written into a profile that does not configure `ui-cua` yet. */
const UI_CUA_ROW = [
  '- id: ui-cua',
  "  name: '@deepseek-ai/dsh-cua'",
  '  config:',
  '    enabled: true',
]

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
 * Drop the retired CUA bundle from the profile manifest so the built-in
 * `ui-cua` row is the only selection mechanism.
 * @returns {'removed' | 'clean' | 'unavailable'} what the manifest looked like.
 */
function migrateBundleSelection() {
  const manifestPath = join(PROFILE_DIR, 'package.json')
  if (!existsSync(manifestPath)) return 'unavailable'
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  let changed = false
  const bundles = manifest?.dsh?.profile?.bundles
  if (Array.isArray(bundles) && bundles.includes(RETIRED_BUNDLE)) {
    manifest.dsh.profile.bundles = bundles.filter((name) => name !== RETIRED_BUNDLE)
    changed = true
  }
  if (manifest?.dependencies !== undefined && Object.hasOwn(manifest.dependencies, RETIRED_BUNDLE)) {
    delete manifest.dependencies[RETIRED_BUNDLE]
    changed = true
  }
  if (!changed) return 'clean'
  writeFileSync(manifestPath, `${JSON.stringify(manifest, undefined, 2)}\n`)
  return 'removed'
}

/**
 * Turn one flow mapping (`{ a: b, c: d }`) into block lines under `config:`.
 * Only the simple `key: value` entries used by profile patches are handled.
 * @param {string} value - the text after `config:`.
 * @returns {string[]} four-space indented mapping lines.
 */
function flowMappingLines(value) {
  const inner = value.trim().replace(/^\{/u, '').replace(/\}$/u, '').trim()
  if (inner === '') return []
  return inner.split(',').map((part) => `    ${part.trim()}`)
}

/**
 * Ensure the profile's top-level `- id: ui-cua` override carries
 * `config.enabled: true`; a single-line flow mapping is normalised to block
 * form so `enabled` can be set next to the operator's other preferences.
 * @returns {'created' | 'added' | 'updated' | 'present' | 'unrecognized'} how
 *   the patch layer reacted.
 */
function ensureUiCuaEnabled() {
  const patchPath = join(PROFILE_DIR, 'cordis.patch.yml')
  if (!existsSync(patchPath)) {
    writeFileSync(patchPath, `${UI_CUA_ROW.join('\n')}\n`)
    return 'created'
  }
  const text = readFileSync(patchPath, 'utf8')
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/u)
  const start = lines.findIndex((entry) => /^- id: ui-cua\s*$/u.test(entry))
  if (start === -1) {
    const next = [...lines]
    if (next.length > 0 && next[next.length - 1] === '') next.pop()
    next.push(...UI_CUA_ROW, '')
    writeFileSync(patchPath, next.join(eol))
    return 'added'
  }
  let end = start + 1
  while (end < lines.length && !lines[end].startsWith('- ') && !lines[end].startsWith('#')) end += 1
  const block = lines.slice(start, end)
  const configIndex = block.findIndex((entry) => /^  config:\s*/u.test(entry))
  if (configIndex === -1) {
    block.push('  config:', '    enabled: true')
    const next = [...lines.slice(0, start), ...block, ...lines.slice(end)]
    writeFileSync(patchPath, next.join(eol))
    return 'updated'
  }
  const inline = block[configIndex].slice(block[configIndex].indexOf(':') + 1).trim()
  if (inline !== '') {
    if (!inline.startsWith('{') || !inline.endsWith('}')) return 'unrecognized'
    const children = flowMappingLines(inline).filter((entry) => !/^\s+enabled\s*:/u.test(entry))
    children.push('    enabled: true')
    block.splice(configIndex, 1, '  config:', ...children)
    const next = [...lines.slice(0, start), ...block, ...lines.slice(end)]
    writeFileSync(patchPath, next.join(eol))
    return 'updated'
  }
  let enabledIndex = -1
  for (let index = configIndex + 1; index < block.length; index += 1) {
    const entry = block[index]
    if (/^ {2}\S/u.test(entry)) break
    if (/^ {4}enabled\s*:/u.test(entry)) {
      enabledIndex = index
      break
    }
  }
  if (enabledIndex !== -1) {
    if (/^ {4}enabled:\s*true\s*$/u.test(block[enabledIndex])) return 'present'
    block[enabledIndex] = '    enabled: true'
    const next = [...lines.slice(0, start), ...block, ...lines.slice(end)]
    writeFileSync(patchPath, next.join(eol))
    return 'updated'
  }
  block.splice(configIndex + 1, 0, '    enabled: true')
  const next = [...lines.slice(0, start), ...block, ...lines.slice(end)]
  writeFileSync(patchPath, next.join(eol))
  return 'updated'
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
  console.log(`  ${ID}: not Windows — Computer Use is a built-in plugin toggled in the app's settings`)
} else if (skipped()) {
  console.log(`  skipping '${ID}' — listed in DSH_PLUGIN_SKIP`)
} else if (!existsSync(join(PROFILE_DIR, 'package.json'))) {
  console.log(`  ${ID}: profile ${PROFILE} is not initialized at ${PROFILE_DIR} — skipping`)
} else {
  console.log(`\n==> Computer Use on Windows (${PROFILE} profile)`)
  const bundleState = migrateBundleSelection()
  const enabledState = ensureUiCuaEnabled()
  const patchState = retireHelperOverride()
  console.log(`  helper: shipped by @deepseek-ai/dsh-cua-windows (native/bin/win-${ARCH})`)
  console.log(`  retired cua bundle: ${
    bundleState === 'removed'
      ? `removed ${RETIRED_BUNDLE}`
      : bundleState === 'unavailable'
        ? 'profile manifest unavailable'
        : 'not listed'
  }`)
  console.log(`  ui-cua.enabled: ${
    enabledState === 'present'
      ? 'true (already set)'
      : enabledState === 'unrecognized'
        ? 'left untouched (config is not a flow or block mapping)'
        : `true (${enabledState})`
  }`)
  console.log(`  helperPath override: ${
    patchState === 'retired'
      ? 'removed (it named the retired local build)'
      : patchState === 'kept'
        ? 'kept (it names a helper other than the retired local build)'
        : patchState
  }`)
  console.log('  restart the application for the profile change to take effect')
}
