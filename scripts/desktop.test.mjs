/**
 * Behavior tests for the desktop launcher environment.
 *
 * `desktopAppEnvironment` decides what `npm run desktop` hands to the Electron
 * app: the runtime home, the repository root, and the tab view module the
 * main-process patch imports. It is the one part of the launch path that runs
 * without starting an app.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

import { ROOT, WEB_HOME } from './toolchain.mjs'
import { desktopAppEnvironment, desktopRunningAt } from './desktop.mjs'

/** Variables a parent DSH runtime exports for its own host process. */
const HOST_VARIABLES = [
  'ELECTRON_RUN_AS_NODE',
  'DSH_INSTALL_DIR',
  'DSH_NODE_EXECUTABLE',
  'DSH_PROFILE',
  'DSH_PROFILE_DIR',
  'DSH_SESSION_ID',
  'DSH_SHELL',
  'DSH_WEB_URL',
]

test('drops the variables a parent host exports for itself', () => {
  const source = { PATH: 'C:\\Windows' }
  for (const name of HOST_VARIABLES) source[name] = 'parent'
  const env = desktopAppEnvironment(source)
  for (const name of HOST_VARIABLES) assert.equal(env[name], undefined, name)
  assert.equal(env.PATH, 'C:\\Windows')
})

test('pins the runtime home and the repository root', () => {
  const env = desktopAppEnvironment({ PATH: 'C:\\Windows' })
  assert.equal(env.DSH_HOME, WEB_HOME)
  assert.equal(env.DSH_GUI_ROOT, ROOT)
})

test('names the tab view module the main-process patch imports', () => {
  const env = desktopAppEnvironment({ PATH: 'C:\\Windows' })
  assert.equal(env.DSH_TABS_VIEW_MODULE, join(ROOT, 'desktop', 'tabs-view', 'main.mjs'))
})

test('an explicit module path wins over the default', () => {
  const env = desktopAppEnvironment({ DSH_TABS_VIEW_MODULE: '  file:///C:/probe/main.mjs  ' })
  assert.equal(env.DSH_TABS_VIEW_MODULE, 'file:///C:/probe/main.mjs')
})

test('keeps the caller environment otherwise', () => {
  const env = desktopAppEnvironment({ PATH: 'C:\\Windows', HTTPS_PROXY: 'http://127.0.0.1:1080' })
  assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:1080')
})

test('matches only the desktop executable of this runtime root', () => {
  const own = 'C:\\repo\\.staging\\desktop\\DeepSeek Harness.exe'
  const other = 'C:\\repo\\desktop\\DeepSeek Harness.exe'
  assert.equal(desktopRunningAt(`${other}\r\n`, own), false)
  assert.equal(desktopRunningAt(`${other}\r\n${own}\r\n`, own), true)
})

test('normalizes executable path case and separators', () => {
  const own = 'C:\\repo\\.staging\\desktop\\DeepSeek Harness.exe'
  assert.equal(desktopRunningAt('c:/repo/.staging/desktop/DeepSeek Harness.exe\n', own), true)
})
