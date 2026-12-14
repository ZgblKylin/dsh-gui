/**
 * Behavior tests for the pinned toolchain PATH helpers.
 *
 * `npm install --global --prefix <dir>` writes shims straight into `<dir>` on
 * Windows and into `<dir>/bin` on POSIX. `toolchainBinDirs` and `pinnedPath`
 * keep nested `pnpm` spawns (such as `verify-deps-before-run` or `dsh plugin`)
 * resolving to the pinned toolchain on both layouts.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { removeTree } from './remove-tree.mjs'
import { pinnedPath, pnpmEntry, toolchainBinDirs } from './toolchain.mjs'

const PREFIX = join('runtime', '.toolchain')

test('POSIX toolchain PATH prepends .toolchain/bin ahead of .toolchain', () => {
  assert.deepEqual(toolchainBinDirs(PREFIX, false, null), [join(PREFIX, 'bin'), PREFIX])
})

test('Windows toolchain PATH prepends .toolchain', () => {
  assert.deepEqual(toolchainBinDirs(PREFIX, true, null), [PREFIX])
})

test('resolved shim directory is placed first without duplicating defaults', () => {
  assert.deepEqual(
    toolchainBinDirs(PREFIX, false, join(PREFIX, 'bin', 'pnpm')),
    [join(PREFIX, 'bin'), PREFIX],
  )
  assert.deepEqual(
    toolchainBinDirs(PREFIX, true, join(PREFIX, 'pnpm.cmd')),
    [PREFIX],
  )
  assert.deepEqual(
    toolchainBinDirs(PREFIX, false, join(PREFIX, 'node_modules', '.bin', 'pnpm')),
    [join(PREFIX, 'node_modules', '.bin'), join(PREFIX, 'bin'), PREFIX],
  )
  assert.deepEqual(
    toolchainBinDirs(PREFIX, true, join(PREFIX, 'node_modules', '.bin', 'pnpm.cmd')),
    [join(PREFIX, 'node_modules', '.bin'), PREFIX],
  )
})

test('pinnedPath prepends toolchain bin dirs and omits a trailing delimiter on empty PATH', () => {
  const expectedPrefix = toolchainBinDirs().join(delimiter)
  assert.equal(pinnedPath('/usr/bin'), `${expectedPrefix}${delimiter}/usr/bin`)
  assert.equal(pinnedPath(''), expectedPrefix)
})

test('pnpmEntry prefers pnpm.mjs over pnpm.cjs in both Windows and POSIX layouts', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-toolchain-test-'))
  t.after(() => removeTree(root))

  const empty = join(root, 'empty')
  mkdirSync(empty, { recursive: true })
  assert.equal(pnpmEntry(empty), null)

  const winBin = join(root, 'win', 'node_modules', 'pnpm', 'bin')
  mkdirSync(winBin, { recursive: true })
  writeFileSync(join(winBin, 'pnpm.cjs'), '')
  assert.equal(pnpmEntry(join(root, 'win')), join(winBin, 'pnpm.cjs'))
  writeFileSync(join(winBin, 'pnpm.mjs'), '')
  assert.equal(pnpmEntry(join(root, 'win')), join(winBin, 'pnpm.mjs'))

  const posixBin = join(root, 'posix', 'lib', 'node_modules', 'pnpm', 'bin')
  mkdirSync(posixBin, { recursive: true })
  writeFileSync(join(posixBin, 'pnpm.cjs'), '')
  assert.equal(pnpmEntry(join(root, 'posix')), join(posixBin, 'pnpm.cjs'))
  writeFileSync(join(posixBin, 'pnpm.mjs'), '')
  assert.equal(pnpmEntry(join(root, 'posix')), join(posixBin, 'pnpm.mjs'))
})
