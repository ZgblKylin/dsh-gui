/**
 * Behavior test for the native tab view capability probe (`src/client/bridge.ts`).
 *
 * The preload publishes `window.dshDesktop.tabViews` whenever the build carries
 * the bridge, but the `dsh-tabs:*` handlers exist only when the main process
 * imported `desktop/tabs-view/main.mjs`. The probe turns that difference into the
 * layer choice: a bridge that rejects `setBounds` with `No handler registered`
 * makes the strip mount the leased `<webview>` layer instead of a native layer
 * whose every call would fail.
 *
 * Runs under plain Node (type stripping) as one in-process script — no test
 * runner, no DOM: the probe only touches the published bridge object.
 *
 * Run: `node tests/tab-view-selection.spec.ts`
 */

import { tabViewsAnswering, type DesktopTabViewsBridge } from '../src/client/bridge.ts'

let failures = 0
/**
 * @param condition - assertion result.
 * @param label - printed on failure.
 */
function check(condition: unknown, label: string): void {
  if (condition === true) return
  failures += 1
  console.error(`FAIL: ${label}`)
}

/** A bridge whose `setBounds` resolves like an installed handler does. */
function answeringBridge(): DesktopTabViewsBridge {
  return {
    setBounds: async (request) => {
      check(request.tabId !== '', 'the probe uses a non-empty tab id')
      check(request.bounds.width === 0 && request.bounds.height === 0, 'the probe requests a zero-size rectangle')
    },
  } as unknown as DesktopTabViewsBridge
}

/** A bridge whose `setBounds` rejects the way an uninstalled handler does. */
function silentBridge(): DesktopTabViewsBridge {
  return {
    setBounds: async () => {
      throw new Error("Error invoking remote method 'dsh-tabs:setBounds': Error: No handler registered for 'dsh-tabs:setBounds'")
    },
  } as unknown as DesktopTabViewsBridge
}

check(await tabViewsAnswering(answeringBridge()) === true, 'an answering bridge confirms the native layer')
check(await tabViewsAnswering(silentBridge()) === false, 'a bridge without handlers falls back')
check(await tabViewsAnswering(undefined) === false, 'no published bridge means no native layer')

const globalCarrier = globalThis as typeof globalThis & { dshDesktop?: unknown }
const saved = globalCarrier.dshDesktop
try {
  globalCarrier.dshDesktop = { protocolVersion: 1, tabViews: silentBridge() }
  check(await tabViewsAnswering() === false, 'the published carrier is probed by default')

  globalCarrier.dshDesktop = { protocolVersion: 1, tabViews: answeringBridge() }
  check(await tabViewsAnswering() === true, 'the published carrier can confirm the native layer')

  globalCarrier.dshDesktop = { protocolVersion: 2, tabViews: answeringBridge() }
  check(await tabViewsAnswering() === false, 'another protocol version is no carrier')

  globalCarrier.dshDesktop = { protocolVersion: 1 }
  check(await tabViewsAnswering() === false, 'a carrier without tabViews falls back')
} finally {
  globalCarrier.dshDesktop = saved
}

if (failures > 0) {
  console.error(`${failures} assertion(s) failed`)
  process.exit(1)
}
console.log('tab-view-selection: all assertions passed')
