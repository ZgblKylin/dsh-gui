/**
 * Unit tests for the plugin-install up-to-date fast path, the latest-tag
 * resolution and the reinstall switches. Run with `npm run test:scripts`.
 *
 * The fast path decides whether `npm run build` spawns `dsh plugin add` for a
 * plugin, so every branch that must NOT skip is covered here: a changed pin, a
 * missing profile dependency, a stale installed version, a foreign nested
 * `node_modules`, a missing bundle entry, and a legacy install the install path
 * would drop. The link (`link:`) predicate is covered too, including the moved
 * checkout case where the recorded link no longer resolves to the package.
 *
 * The latest resolution is exercised against a stub registry: a wrapper's
 * `<package>@latest` spec must become an exact version before the install, a
 * failed answer must fall back to the tag, and the answer cache must survive
 * repeated lookups without masking a changed registry.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  fetchLatestVersion,
  linkDependencyUpToDate,
  npmPluginUpToDate,
  parseNpmrc,
  reinstallRequested,
  releaseAgeHours,
  removeLegacyInsertBlocks,
  removeLegacyOverrideBlocks,
  reportIncompatiblePlugins,
  resolveInstallableSpec,
  resolveLatestSpec,
} from './plugin-install.mjs'

/** Name/version pair used by most cases. */
const NAME = 'dsh-demo'
const SPEC = `${NAME}@1.2.3`

/**
 * Fabricate a web profile holding one installed npm package.
 *
 * @param {import('node:test').TestContext} t - test context (temp cleanup).
 * @param {{ installedVersion?: string, depValue?: string, bundles?: string[] | null,
 *   insertRow?: { id: string, name: string, shape?: 'insert' | 'top' } | null,
 *   nested?: boolean, bundlePatch?: boolean, name?: string, spec?: string }} [options]
 * @returns {{ profileDir: string, name: string, spec: string }}
 */
function makeProfile(t, options = {}) {
  const spec = options.spec ?? SPEC
  const name = options.name ?? spec.slice(0, spec.lastIndexOf('@'))
  const version = options.installedVersion ?? spec.slice(spec.lastIndexOf('@') + 1)
  const root = mkdtempSync(join(tmpdir(), 'dsh-gui-plugin-install-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const profileDir = join(root, 'profiles', 'web')
  const packageDir = join(profileDir, 'node_modules', ...name.split('/'))
  mkdirSync(packageDir, { recursive: true })

  const dependencies = { [name]: options.depValue ?? version }
  const dsh = { profile: { bundles: options.bundles ?? [name] } }
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'dsh-profile-web', dependencies, dsh }))

  const manifest = { name, version: options.installedVersion ?? version }
  if (options.bundlePatch !== false) manifest.dsh = { bundle: { patch: './cordis.patch.yml' } }
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify(manifest))

  if (options.nested === true) {
    const stale = join(packageDir, 'node_modules', 'stale-peer')
    mkdirSync(stale, { recursive: true })
    writeFileSync(join(stale, 'package.json'), JSON.stringify({ name: 'stale-peer', version: '0.0.1' }))
  }
  const patch = options.insertRow == null
    ? '[]\n'
    : options.insertRow.shape === 'top'
      ? `- id: ${options.insertRow.id}\n  name: ${options.insertRow.name}\n`
      : `- insert:\n    - id: ${options.insertRow.id}\n      name: ${options.insertRow.name}\n`
  writeFileSync(join(profileDir, 'cordis.patch.yml'), patch)
  return { profileDir, name, spec }
}

test('an exact pin that is installed, bundled and unmarked is skipped', (t) => {
  const { profileDir, spec } = makeProfile(t)
  assert.equal(npmPluginUpToDate(profileDir, spec), true)
})

test('a missing profile directory is never skipped', (t) => {
  const { profileDir, spec } = makeProfile(t)
  assert.equal(npmPluginUpToDate(join(profileDir, '..', 'nonexistent'), spec), false)
})

test('a bundle package absent from dsh.profile.bundles is installed again', (t) => {
  const { profileDir, spec } = makeProfile(t, { bundles: [] })
  assert.equal(npmPluginUpToDate(profileDir, spec), false)
})

test('a different installed version is installed again', (t) => {
  const { profileDir, spec } = makeProfile(t, { installedVersion: '1.2.2' })
  assert.equal(npmPluginUpToDate(profileDir, spec), false)
})

test('a profile dependency recorded at another version is installed again', (t) => {
  const { profileDir, spec } = makeProfile(t, { depValue: '1.2.2' })
  assert.equal(npmPluginUpToDate(profileDir, spec), false)
})

test('a foreign nested node_modules blocks the skip', (t) => {
  const { profileDir, spec } = makeProfile(t, { nested: true })
  assert.equal(npmPluginUpToDate(profileDir, spec), false)
})

test('a legacy installer insert blocks the skip (the install path drops it)', (t) => {
  const { profileDir, spec } = makeProfile(t, { insertRow: { id: 'demo', name: NAME, shape: 'insert' } })
  assert.equal(npmPluginUpToDate(profileDir, spec), false)
})

test('a hand-authored top-level row does not block the skip', (t) => {
  const { profileDir, spec } = makeProfile(t, { insertRow: { id: 'demo', name: NAME, shape: 'top' } })
  assert.equal(npmPluginUpToDate(profileDir, spec), true)
})

test('a non-bundle package needs its mount row, matched by the explicit mount id', (t) => {
  const withRow = makeProfile(t, {
    bundlePatch: false,
    insertRow: { id: 'custom', name: NAME, shape: 'insert' },
  })
  assert.equal(npmPluginUpToDate(withRow.profileDir, withRow.spec), false)
  assert.equal(npmPluginUpToDate(withRow.profileDir, withRow.spec, { id: 'custom', name: NAME }), true)

  const withoutRow = makeProfile(t, { bundlePatch: false })
  assert.equal(npmPluginUpToDate(withoutRow.profileDir, withoutRow.spec), false)
})

test('tags and ranges are never skipped; scoped and prerelease exact pins are', (t) => {
  const pinned = makeProfile(t)
  assert.equal(npmPluginUpToDate(pinned.profileDir, `${NAME}@latest`), false)
  assert.equal(npmPluginUpToDate(pinned.profileDir, `${NAME}@^1.2.0`), false)

  const scoped = makeProfile(t, { spec: '@scope/dsh-demo@0.4.2' })
  assert.equal(npmPluginUpToDate(scoped.profileDir, '@scope/dsh-demo@0.4.2'), true)

  const pre = makeProfile(t, { spec: 'dsh-pre@0.1.7-rc.2' })
  assert.equal(npmPluginUpToDate(pre.profileDir, 'dsh-pre@0.1.7-rc.2'), true)
})

test('a link: dependency is skipped only when it resolves to this package', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-gui-plugin-link-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const packageDir = join(root, 'package')
  const otherDir = join(root, 'other')
  const profileDir = join(root, 'profiles', 'web')
  mkdirSync(packageDir, { recursive: true })
  mkdirSync(otherDir, { recursive: true })
  mkdirSync(join(profileDir, 'node_modules'), { recursive: true })
  const manifest = { name: 'dsh-demo-link', version: '0.0.1', dsh: { bundle: { patch: './cordis.patch.yml' } } }
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify(manifest))
  writeFileSync(join(otherDir, 'package.json'), JSON.stringify(manifest))
  writeFileSync(
    join(profileDir, 'package.json'),
    JSON.stringify({
      name: 'dsh-profile-web',
      dependencies: { 'dsh-demo-link': `link:${packageDir}` },
      dsh: { profile: { bundles: ['dsh-demo-link'] } },
    }),
  )
  writeFileSync(join(profileDir, 'cordis.patch.yml'), '[]\n')

  const link = join(profileDir, 'node_modules', 'dsh-demo-link')
  symlinkSync(packageDir, link, process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(linkDependencyUpToDate(profileDir, packageDir, 'dsh-demo-link', manifest, null), true)

  // A checkout that moved: the profile still records link:<packageDir>, but the
  // link now resolves somewhere else, so `dsh plugin add` must run again.
  rmSync(link, { force: true })
  symlinkSync(otherDir, link, process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(linkDependencyUpToDate(profileDir, packageDir, 'dsh-demo-link', manifest, null), false)
})

test('an installed plugin the running dsh rejects is reported but not removed', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-gui-plugin-report-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const profileDir = join(root, 'profiles', 'web')
  const packageDir = join(profileDir, 'node_modules', 'dsh-demo-stale')
  mkdirSync(packageDir, { recursive: true })
  writeFileSync(
    join(profileDir, 'package.json'),
    JSON.stringify({ name: 'dsh-profile-web', dependencies: { 'dsh-demo-stale': '1.0.0' } }, null, 2),
  )
  writeFileSync(
    join(packageDir, 'package.json'),
    JSON.stringify({ name: 'dsh-demo-stale', version: '1.0.0', engines: { dsh: '>=0.2.0-rc.1 <0.2.1-0' } }),
  )
  // Stand-in for the runtime's own evaluator: any engines.dsh declaration is
  // rejected, so the report path needs no real dsh installation.
  const evaluator = join(root, 'evaluator.cjs')
  writeFileSync(evaluator, [
    "'use strict'",
    "exports.getDshRuntimeVersion = () => '0.2.3-alpha.4'",
    'exports.readProfileVersionExemptions = () => ({})',
    "exports.evaluatePluginCompatibility = (manifest) => manifest.engines?.dsh === undefined ? undefined : {",
    "  name: manifest.name, version: manifest.version, runtimeVersion: '0.2.3-alpha.4',",
    "  requirements: { 'engines.dsh': manifest.engines.dsh }, exempted: false,",
    '}',
    '',
  ].join('\n'))

  const rejected = reportIncompatiblePlugins({
    dshHome: root,
    profile: 'web',
    compatibilityModule: evaluator,
    runtimeVersion: '0.2.3-alpha.4',
  })

  assert.deepEqual(rejected.map((item) => item.name), ['dsh-demo-stale'])
  assert.deepEqual(rejected[0].requirements, { 'engines.dsh': '>=0.2.0-rc.1 <0.2.1-0' })
  const profile = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
  assert.equal(profile.dependencies['dsh-demo-stale'], '1.0.0')
  assert.equal(existsSync(join(packageDir, 'package.json')), true)
})

test('reinstall switches disable the fast path', (t) => {
  const previousRebuild = process.env.DSH_PLUGIN_REBUILD
  const previousForce = process.env.DSH_PLUGIN_FORCE_INSTALL
  t.after(() => {
    if (previousRebuild === undefined) delete process.env.DSH_PLUGIN_REBUILD
    else process.env.DSH_PLUGIN_REBUILD = previousRebuild
    if (previousForce === undefined) delete process.env.DSH_PLUGIN_FORCE_INSTALL
    else process.env.DSH_PLUGIN_FORCE_INSTALL = previousForce
  })

  delete process.env.DSH_PLUGIN_REBUILD
  delete process.env.DSH_PLUGIN_FORCE_INSTALL
  assert.equal(reinstallRequested(), false)

  process.env.DSH_PLUGIN_REBUILD = '1'
  assert.equal(reinstallRequested(), true)
  delete process.env.DSH_PLUGIN_REBUILD

  process.env.DSH_PLUGIN_FORCE_INSTALL = '1'
  assert.equal(reinstallRequested(), true)
})

/**
 * Start a stub npm registry that answers `/<name>/latest`.
 *
 * @param {import('node:test').TestContext} t - test context (server cleanup).
 * @param {Record<string, { status?: number, body: string, contentType?: string }>} routes -
 *   keyed by decoded request path without the leading slash.
 * @returns {Promise<{ base: string, requests: string[] }>} registry base URL and
 *   the raw request paths it received.
 */
async function startRegistry(t, routes) {
  const requests = []
  const server = createServer((request, response) => {
    requests.push(request.url ?? '')
    const path = decodeURIComponent((request.url ?? '').replace(/^\//, ''))
    const route = routes[path]
    if (route === undefined) {
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end('{"error":"not found"}')
      return
    }
    response.writeHead(route.status ?? 200, { 'content-type': route.contentType ?? 'application/json' })
    response.end(route.body)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('stub registry has no address')
  return { base: `http://127.0.0.1:${address.port}`, requests }
}

/** Point the pipeline at a stub registry for one test. */
function overrideRegistryEnv(t, base) {
  const previous = process.env.DSH_PLUGIN_NPM_REGISTRY_BASE
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_PLUGIN_NPM_REGISTRY_BASE
    else process.env.DSH_PLUGIN_NPM_REGISTRY_BASE = previous
  })
  process.env.DSH_PLUGIN_NPM_REGISTRY_BASE = base
}

test('npmrc parsing keeps registry keys and drops comments, quotes and blanks', () => {
  const config = parseNpmrc([
    '; line comment',
    '# another comment',
    'registry=https://registry.example/',
    '@scope:registry = "https://scoped.example"',
    "shell-quoted='https://quoted.example'",
    'malformed',
    'empty=',
  ].join('\r\n'))
  assert.equal(config.registry, 'https://registry.example/')
  assert.equal(config['@scope:registry'], 'https://scoped.example')
  assert.equal(config['shell-quoted'], 'https://quoted.example')
  assert.equal(config.malformed, undefined)
  assert.equal(config.empty, undefined)
})

test('a latest spec resolves to the exact registry version', async (t) => {
  const registry = await startRegistry(t, {
    'dsh-demo/latest': { body: JSON.stringify({ version: '1.4.2' }) },
    '@scope/dsh-demo/latest': { body: JSON.stringify({ version: '0.9.0' }) },
  })

  assert.deepEqual(
    await resolveLatestSpec('dsh-demo@latest', { registryBase: registry.base }),
    { name: 'dsh-demo', spec: 'dsh-demo@1.4.2', version: '1.4.2' },
  )
  assert.equal((await resolveLatestSpec('@scope/dsh-demo@latest', { registryBase: registry.base })).spec, '@scope/dsh-demo@0.9.0')
  assert.ok(registry.requests.includes('/dsh-demo/latest'))
  assert.ok(registry.requests.includes('/%40scope%2Fdsh-demo/latest'))
})

test('an unusable registry answer keeps the tag spec', async (t) => {
  const registry = await startRegistry(t, {
    'http-error/latest': { status: 500, body: '{}' },
    'not-json/latest': { body: '<html></html>', contentType: 'text/html' },
    'no-version/latest': { body: JSON.stringify({ name: 'no-version' }) },
  })

  for (const name of ['http-error', 'not-json', 'no-version']) {
    const resolved = await resolveLatestSpec(`${name}@latest`, { registryBase: registry.base })
    assert.equal(resolved.spec, `${name}@latest`)
    assert.equal(typeof resolved.error, 'string')
    assert.equal(resolved.version, undefined)
  }
})

test('a registry answer is cached per harness home and reused', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-gui-npm-cache-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const registry = await startRegistry(t, {
    'dsh-demo/latest': { body: JSON.stringify({ version: '2.0.0' }) },
  })
  overrideRegistryEnv(t, registry.base)

  assert.deepEqual(await fetchLatestVersion('dsh-demo', { dshHome: home }), { version: '2.0.0' })
  assert.deepEqual(await fetchLatestVersion('dsh-demo', { dshHome: home }), { version: '2.0.0' })
  assert.equal(registry.requests.length, 1)

  const cache = JSON.parse(readFileSync(join(home, 'gui', 'npm-latest.json'), 'utf8'))
  assert.equal(cache.registry, registry.base)
  assert.equal(cache.answers['dsh-demo'].version, '2.0.0')
})

test('an expired answer is looked up again', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-gui-npm-cache-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const registry = await startRegistry(t, {
    'dsh-demo/latest': { body: JSON.stringify({ version: '2.0.0' }) },
  })
  overrideRegistryEnv(t, registry.base)

  await fetchLatestVersion('dsh-demo', { dshHome: home })
  const cachePath = join(home, 'gui', 'npm-latest.json')
  const cache = JSON.parse(readFileSync(cachePath, 'utf8'))
  cache.answers['dsh-demo'].at = Date.now() - 6 * 60_000
  writeFileSync(cachePath, JSON.stringify(cache))

  await fetchLatestVersion('dsh-demo', { dshHome: home })
  assert.equal(registry.requests.length, 2)
})

test('a failed lookup is cached briefly', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-gui-npm-cache-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const registry = await startRegistry(t, {
    'dsh-demo/latest': { status: 500, body: '{}' },
  })
  overrideRegistryEnv(t, registry.base)

  assert.equal(typeof (await fetchLatestVersion('dsh-demo', { dshHome: home })).error, 'string')
  assert.equal(typeof (await fetchLatestVersion('dsh-demo', { dshHome: home })).error, 'string')
  assert.equal(registry.requests.length, 1)
})

test('the release-age window defaults to 24 hours and honors its override', () => {
  const previous = process.env.DSH_PLUGIN_MIN_AGE_HOURS
  try {
    delete process.env.DSH_PLUGIN_MIN_AGE_HOURS
    assert.equal(releaseAgeHours(), 24)
    process.env.DSH_PLUGIN_MIN_AGE_HOURS = '6'
    assert.equal(releaseAgeHours(), 6)
    process.env.DSH_PLUGIN_MIN_AGE_HOURS = 'nonsense'
    assert.equal(releaseAgeHours(), 24)
  } finally {
    if (previous === undefined) delete process.env.DSH_PLUGIN_MIN_AGE_HOURS
    else process.env.DSH_PLUGIN_MIN_AGE_HOURS = previous
  }
})

/** One registry document pair: the `latest` tag and the full packument. */
function packumentRoutes({ latest, time, versions }) {
  return {
    'dsh-demo/latest': { body: JSON.stringify({ version: latest }) },
    'dsh-demo': {
      body: JSON.stringify({
        'dist-tags': { latest },
        time,
        versions: Object.fromEntries(versions.map((version) => [version, {}])),
      }),
    },
  }
}

test('a latest tag inside the window resolves to the newest older release', async (t) => {
  const now = Date.now()
  const registry = await startRegistry(t, packumentRoutes({
    latest: '1.4.2',
    time: {
      created: new Date(now - 30 * 24 * 3_600_000).toISOString(),
      '1.4.1': new Date(now - 30 * 24 * 3_600_000).toISOString(),
      '1.4.2': new Date(now - 3_600_000).toISOString(),
    },
    versions: ['1.4.1', '1.4.2'],
  }))

  assert.deepEqual(
    await resolveInstallableSpec('dsh-demo', { registryBase: registry.base }),
    { version: '1.4.1', rawVersion: '1.4.2', deferred: true },
  )
  assert.ok(registry.requests.includes('/dsh-demo'))
})

test('a latest tag outside the window stays the install target', async (t) => {
  const old = new Date(Date.now() - 30 * 24 * 3_600_000).toISOString()
  const registry = await startRegistry(t, packumentRoutes({
    latest: '1.4.2',
    time: { created: old, '1.4.1': old, '1.4.2': old },
    versions: ['1.4.1', '1.4.2'],
  }))

  assert.deepEqual(
    await resolveInstallableSpec('dsh-demo', { registryBase: registry.base }),
    { version: '1.4.2', rawVersion: '1.4.2', deferred: false },
  )
})

test('an installed version the window covers is kept without re-resolving', async (t) => {
  const old = new Date(Date.now() - 30 * 24 * 3_600_000).toISOString()
  const registry = await startRegistry(t, packumentRoutes({
    latest: '1.4.2',
    time: { created: old, '1.4.1': old, '1.4.2': old },
    versions: ['1.4.1', '1.4.2'],
  }))

  assert.deepEqual(
    await resolveInstallableSpec('dsh-demo', { registryBase: registry.base, installedVersion: '1.4.2' }),
    { version: '1.4.2', rawVersion: '1.4.2', deferred: false },
  )
  assert.ok(registry.requests.includes('/dsh-demo'))
})

test('an installed version inside the window is replaced by the newest older release', async (t) => {
  const now = Date.now()
  const old = new Date(now - 30 * 24 * 3_600_000).toISOString()
  const registry = await startRegistry(t, packumentRoutes({
    latest: '1.4.2',
    time: { created: old, '1.4.1': old, '1.4.2': new Date(now - 3_600_000).toISOString() },
    versions: ['1.4.1', '1.4.2'],
  }))

  // The installed release is too young for pnpm's gate, so the profile lockfile
  // would fail every later `dsh plugin` command: resolve it away instead.
  assert.deepEqual(
    await resolveInstallableSpec('dsh-demo', { registryBase: registry.base, installedVersion: '1.4.2' }),
    { version: '1.4.1', rawVersion: '1.4.2', deferred: true },
  )
})

test('a failed packument keeps the tag version instead of hiding the update', async (t) => {
  const registry = await startRegistry(t, {
    'dsh-demo/latest': { body: JSON.stringify({ version: '1.4.2' }) },
    'dsh-demo': { status: 500, body: '{}' },
  })

  const resolved = await resolveInstallableSpec('dsh-demo', { registryBase: registry.base })
  assert.equal(resolved.version, '1.4.2')
  assert.equal(resolved.rawVersion, '1.4.2')
  assert.equal(resolved.deferred, false)
  assert.equal(resolved.unavailable, true)
})

test('legacy Computer Use insert rows are removed by id and package name', () => {
  const patch = [
    '- insert:',
    '    - id: browser-use',
    "      name: '@deepseek-ai/dsh-browser-use'",
    '- insert:',
    '    - id: computer-use',
    "      name: '@deepseek-ai/dsh-computer-use'",
    '- insert:',
    '    - id: computer-use-cua-driver-native',
    "      name: '@deepseek-ai/dsh-experimental-computer-use-cua-driver-native'",
    '- id: web',
    "  name: '@deepseek-ai/dsh-web'",
    '',
  ].join('\n')

  let text = patch
  let removed = 0
  for (const mount of [
    { id: 'computer-use', name: '@deepseek-ai/dsh-computer-use' },
    { id: 'computer-use-cua-driver-native', name: '@deepseek-ai/dsh-experimental-computer-use-cua-driver-native' },
  ]) {
    const result = removeLegacyInsertBlocks(text, mount)
    text = result.text
    removed += result.removed
  }
  assert.equal(removed, 2)
  assert.match(text, /id: browser-use/)
  assert.match(text, /id: web/)
  assert.doesNotMatch(text, /computer-use/)
})

test('legacy id-targeted override blocks are removed without touching unrelated content', () => {
  const patch = [
    '# profile patch',
    '- insert:',
    '    - id: browser-use',
    "      name: '@deepseek-ai/dsh-browser-use'",
    '- id: auto-review-model',
    "  name: dsh-auto-review-model",
    '  config:',
    '    provider: opencode-go',
    '    model: deepseek-v4.1-flash',
    '- id: web',
    "  name: '@deepseek-ai/dsh-web'",
    '',
  ].join('\n')
  const result = removeLegacyOverrideBlocks(patch, { id: 'auto-review-model', name: 'dsh-auto-review-model' })
  assert.equal(result.removed, 1)
  assert.match(result.text, /# profile patch/)
  assert.match(result.text, /id: browser-use/)
  assert.match(result.text, /id: web/)
  assert.doesNotMatch(result.text, /auto-review-model/)
  assert.equal(result.text.endsWith('\n'), true)

  const named = [
    '- id: auto-review-model',
    '  name: some-other-plugin',
    '  config:',
    '    enabled: false',
    '',
  ].join('\n')
  assert.deepEqual(
    removeLegacyOverrideBlocks(named, { id: 'auto-review-model', name: 'dsh-auto-review-model' }),
    { text: named, removed: 0 },
  )

  const onlyComments = [
    '# template comments',
    '# stay in place',
    '- id: auto-review-model',
    '  config:',
    '    enabled: false',
    '',
  ].join('\n')
  const emptied = removeLegacyOverrideBlocks(onlyComments, { id: 'auto-review-model', name: 'dsh-auto-review-model' })
  assert.equal(emptied.removed, 1)
  assert.equal(emptied.text, '# template comments\n# stay in place\n[]\n')
})

/**
 * Write a fake dsh CLI carrier for the legacy Computer Use migration test:
 * it records `plugin --profile <p> remove <names...>` calls and removes the
 * named dependencies and bundle selections from the profile manifest.
 * @param {string} root - temp root that also holds the carrier files.
 * @returns {{ command: string, logPath: string }} executable path and call log.
 */
function makeFakeCarrier(root) {
  const carrierDir = join(root, 'carrier')
  mkdirSync(carrierDir, { recursive: true })
  const scriptPath = join(carrierDir, 'carrier.mjs')
  const logPath = join(carrierDir, 'calls.jsonl')
  writeFileSync(scriptPath, [
    "import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'",
    "import { join } from 'node:path'",
    'const args = process.argv.slice(2)',
    "appendFileSync(process.env.CARRIER_LOG, JSON.stringify(args) + '\\n')",
    "if (args[0] === 'plugin' && args.includes('remove')) {",
    "  const profile = args[args.indexOf('--profile') + 1]",
    "  const names = args.slice(args.indexOf('remove') + 1).filter((arg) => !arg.startsWith('--'))",
    "  const manifestPath = join(process.env.DSH_HOME, 'profiles', profile, 'package.json')",
    "  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))",
    '  for (const name of names) delete manifest.dependencies[name]',
    "  if (Array.isArray(manifest.dsh?.profile?.bundles)) manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter((name) => !names.includes(name))",
    "  writeFileSync(manifestPath, JSON.stringify(manifest, undefined, 2) + '\\n')",
    '}',
    '',
  ].join('\n'))
  if (process.platform === 'win32') {
    const cmdPath = join(carrierDir, 'carrier.cmd')
    writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`)
    return { command: cmdPath, logPath }
  }
  const shPath = join(carrierDir, 'carrier.sh')
  writeFileSync(shPath, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$@"\n`)
  chmodSync(shPath, 0o755)
  return { command: shPath, logPath }
}

test('the legacy Computer Use migration retires old rows and dependencies once', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-gui-cua-legacy-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const runtimeRoot = join(root, 'runtime')
  const pnpmShim = process.platform === 'win32'
    ? join(runtimeRoot, '.toolchain', 'node_modules', '.bin', 'pnpm.cmd')
    : join(runtimeRoot, '.toolchain', 'bin', 'pnpm')
  mkdirSync(dirname(pnpmShim), { recursive: true })
  writeFileSync(pnpmShim, '')

  const dshHome = join(root, 'home')
  const profileDir = join(dshHome, 'profiles', 'web')
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web',
    dependencies: {
      '@deepseek-ai/dsh-browser-use': '0.3.0-rc.2',
      '@deepseek-ai/dsh-computer-use': '0.2.2-alpha.2',
      '@deepseek-ai/dsh-experimental-computer-use-cua-driver-native': '0.2.2-alpha.2',
    },
  }, undefined, 2) + '\n')
  writeFileSync(join(profileDir, 'cordis.patch.yml'), [
    '- insert:',
    '    - id: browser-use',
    "      name: '@deepseek-ai/dsh-browser-use'",
    '- insert:',
    '    - id: computer-use',
    "      name: '@deepseek-ai/dsh-computer-use'",
    '- insert:',
    '    - id: computer-use-cua-driver-native',
    "      name: '@deepseek-ai/dsh-experimental-computer-use-cua-driver-native'",
    '- id: web',
    "  name: '@deepseek-ai/dsh-web'",
    '',
  ].join('\n'))
  const carrier = makeFakeCarrier(root)
  const script = fileURLToPath(new URL('../plugins/harness/cua-legacy.mjs', import.meta.url))
  const env = {
    ...process.env,
    DSH_HOME: dshHome,
    DSH_GUI_RUNTIME_ROOT: runtimeRoot,
    DSH_PLUGIN_PROFILE: 'web',
    DSH_PLUGIN_DSH_CLI: carrier.command,
    DSH_PLUGIN_SKIP: '',
    DSH_PLUGIN_FORCE_INSTALL: '',
    CARRIER_LOG: carrier.logPath,
  }

  const first = spawnSync(process.execPath, [script], { env, encoding: 'utf8' })
  assert.equal(first.status, 0, first.stderr || first.stdout)
  assert.match(first.stdout, /removed 2 legacy manual mount row\(s\)/)
  assert.match(
    first.stdout,
    /removed legacy profile dependencies: @deepseek-ai\/dsh-computer-use, @deepseek-ai\/dsh-experimental-computer-use-cua-driver-native/,
  )

  const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
  assert.deepEqual(Object.keys(manifest.dependencies), ['@deepseek-ai/dsh-browser-use'])
  const cleanedPatch = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
  assert.match(cleanedPatch, /id: browser-use/)
  assert.match(cleanedPatch, /id: web/)
  assert.doesNotMatch(cleanedPatch, /computer-use/)

  const calls = readFileSync(carrier.logPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], [
    'plugin', '--profile', 'web', 'remove',
    '@deepseek-ai/dsh-computer-use',
    '@deepseek-ai/dsh-experimental-computer-use-cua-driver-native',
  ])

  // Idempotent: the second run finds nothing to retire and leaves the profile
  // and carrier call log untouched.
  const second = spawnSync(process.execPath, [script], { env, encoding: 'utf8' })
  assert.equal(second.status, 0, second.stderr || second.stdout)
  assert.match(second.stdout, /no legacy Computer Use wrapper entries remain/)
  assert.equal(readFileSync(carrier.logPath, 'utf8').trim().split('\n').length, 1)
  assert.equal(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8'), cleanedPatch)
})

test('the legacy Auto review model override migration retires the plugin once', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-gui-auto-review-legacy-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const runtimeRoot = join(root, 'runtime')
  const pnpmShim = process.platform === 'win32'
    ? join(runtimeRoot, '.toolchain', 'node_modules', '.bin', 'pnpm.cmd')
    : join(runtimeRoot, '.toolchain', 'bin', 'pnpm')
  mkdirSync(dirname(pnpmShim), { recursive: true })
  writeFileSync(pnpmShim, '')

  const dshHome = join(root, 'home')
  const profileDir = join(dshHome, 'profiles', 'web')
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web',
    dependencies: {
      'dsh-auto-review-model': 'link:D:/retired/plugins/harness/auto-review-model',
      'dsh-browser-use': '0.3.0-rc.2',
    },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-web-app', 'dsh-auto-review-model', 'dsh-browser-use'] } },
  }, undefined, 2) + '\n')
  writeFileSync(join(profileDir, 'cordis.patch.yml'), [
    '# profile patch',
    '- insert:',
    '    - id: browser-use',
    "      name: '@deepseek-ai/dsh-browser-use'",
    '- id: auto-review-model',
    '  config:',
    '    provider: opencode-go',
    '    model: deepseek-v4.1-flash',
    '- id: web',
    "  name: '@deepseek-ai/dsh-web'",
    '',
  ].join('\n'))
  mkdirSync(join(profileDir, 'node_modules', 'dsh-auto-review-model'), { recursive: true })
  writeFileSync(join(profileDir, 'node_modules', 'dsh-auto-review-model', 'stale.txt'), 'stale\n')
  mkdirSync(join(profileDir, 'node_modules', '.ignored_dsh-auto-review-model'), { recursive: true })

  const carrier = makeFakeCarrier(root)
  const script = fileURLToPath(new URL('../plugins/harness/auto-review-legacy.mjs', import.meta.url))
  const env = {
    ...process.env,
    DSH_HOME: dshHome,
    DSH_GUI_RUNTIME_ROOT: runtimeRoot,
    DSH_PLUGIN_PROFILE: 'web',
    DSH_PLUGIN_DSH_CLI: carrier.command,
    DSH_PLUGIN_SKIP: '',
    DSH_PLUGIN_FORCE_INSTALL: '',
    CARRIER_LOG: carrier.logPath,
  }

  const first = spawnSync(process.execPath, [script], { env, encoding: 'utf8' })
  assert.equal(first.status, 0, first.stderr || first.stdout)
  assert.match(first.stdout, /removed 1 legacy profile patch override\(s\) for 'auto-review-model'/)
  assert.match(first.stdout, /removed legacy profile dependency: dsh-auto-review-model/)
  assert.match(first.stdout, /removed node_modules entry for 'dsh-auto-review-model'/)
  assert.match(first.stdout, /removed pnpm residue for 'dsh-auto-review-model'/)
  assert.equal(existsSync(join(profileDir, 'node_modules', 'dsh-auto-review-model')), false)
  assert.equal(existsSync(join(profileDir, 'node_modules', '.ignored_dsh-auto-review-model')), false)

  const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
  assert.deepEqual(Object.keys(manifest.dependencies), ['dsh-browser-use'])
  assert.deepEqual(manifest.dsh.profile.bundles, ['@deepseek-ai/dsh-web-app', 'dsh-browser-use'])
  const cleanedPatch = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
  assert.match(cleanedPatch, /id: browser-use/)
  assert.match(cleanedPatch, /id: web/)
  assert.doesNotMatch(cleanedPatch, /auto-review-model/)

  const calls = readFileSync(carrier.logPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], ['plugin', '--profile', 'web', 'remove', 'dsh-auto-review-model'])

  const second = spawnSync(process.execPath, [script], { env, encoding: 'utf8' })
  assert.equal(second.status, 0, second.stderr || second.stdout)
  assert.match(second.stdout, /no legacy Auto review model override entries remain/)
  assert.equal(readFileSync(carrier.logPath, 'utf8').trim().split('\n').length, 1)
  assert.equal(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8'), cleanedPatch)
})
