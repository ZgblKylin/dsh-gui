/**
 * Regression test for remote-guest localStorage preservation
 * (`src/client/guest-storage.ts`).
 *
 * The desktop shell gives every remote `<webview>` a per-process storage
 * partition, so a guest's `localStorage` would be lost on every restart. The
 * plugin carries a snapshot in the application document's own localStorage and
 * writes the missing keys back through `executeJavaScript` in the guest's origin.
 *
 * This test drives the real scripts: the fake guest runs the captured
 * `executeJavaScript` source against a fake `window.localStorage`,
 * `window.sessionStorage`, and `location`, so the comparison, the port-tolerant
 * host guard, and the marker are exercised as written. It then mounts the real
 * view layer over a fake DOM to cover the periodic snapshot, the single-flight
 * write, and the bounded flush before a guest is torn down.
 *
 * Runs under plain Node (type stripping) as one in-process script — no test
 * runner, no child processes, no browser.
 *
 * Run: `node tests/guest-storage.spec.ts`
 */
import {
  GUEST_STORAGE_FLUSH_TIMEOUT_MS,
  GUEST_STORAGE_KEY_PREFIX,
  GUEST_STORAGE_LIMIT_BYTES,
  GUEST_STORAGE_MARKER_KEY,
  GUEST_STORAGE_SAVE_INTERVAL_MS,
  guestStorageKey,
  removeGuestStorageSnapshot,
  restoreGuestStorage,
  saveGuestStorageSnapshot,
} from '../src/client/guest-storage.ts'
import { createRemoteView, type RemoteView } from '../src/client/view.ts'

let failures = 0
/** @returns whether the assertion held; counts a mismatch as a failure. */
function check(condition: unknown, label: string): void {
  if (condition) return
  failures += 1
  console.error(`FAIL: ${label}`)
}

/** Web Storage with the shape both the application document and a guest see. */
class FakeStorage {
  readonly entries = new Map<string, string>()

  get length(): number {
    return this.entries.size
  }

  key(index: number): string | null {
    return [...this.entries.keys()][index] ?? null
  }

  getItem(key: string): string | null {
    return this.entries.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    this.entries.set(key, value)
  }

  removeItem(key: string): void {
    this.entries.delete(key)
  }
}

/** One fake guest document: its own localStorage and sessionStorage plus an origin. */
class FakeGuest {
  readonly local = new FakeStorage()
  readonly session = new FakeStorage()
  readonly scope = { localStorage: this.local, sessionStorage: this.session }
  origin = 'http://127.0.0.1:3080'

  /** Evaluate one captured guest script with the guest's own globals. */
  execute(code: string): unknown {
    const run = new Function('window', 'location', `return (${code})`)
    const result: unknown = run(this.scope, { origin: this.origin })
    return result
  }
}

/** The `<webview>` evaluation channel; `fail` simulates a destroyed guest. */
class FakeWebview {
  readonly guest = new FakeGuest()
  readonly scripts: string[] = []
  fail = false

  async executeJavaScript(code: string): Promise<unknown> {
    this.scripts.push(code)
    if (this.fail) throw new Error('guest destroyed')
    return this.guest.execute(code)
  }
}

/** The snapshot one saved tab carries, as the test writes it directly. */
interface RawSnapshot {
  readonly origin: string
  readonly entries: Record<string, string>
  readonly updatedAt: number
}

/** @returns `value` as a raw snapshot, asserting its documented shape. */
function snapshotOf(value: string | null): RawSnapshot | undefined {
  if (value === null) return undefined
  const parsed: unknown = JSON.parse(value)
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const record: Record<string, unknown> = parsed as Record<string, unknown>
  if (typeof record.origin !== 'string') return undefined
  if (typeof record.updatedAt !== 'number') return undefined
  const entries = record.entries
  if (typeof entries !== 'object' || entries === null) return undefined
  const result: Record<string, string> = {}
  for (const [key, entry] of Object.entries(entries as Record<string, unknown>)) {
    if (typeof entry !== 'string') return undefined
    result[key] = entry
  }
  return { origin: record.origin, entries: result, updatedAt: record.updatedAt }
}

/** Write one snapshot into the application storage for `tabId`. */
function storeSnapshot(storage: FakeStorage, tabId: string, snapshot: RawSnapshot): void {
  storage.setItem(guestStorageKey(tabId), JSON.stringify(snapshot))
}

/** Save the guest's storage, then restore it into a cleared guest. */
async function roundTrip(): Promise<void> {
  const storage = new FakeStorage()
  const webview = new FakeWebview()
  webview.guest.local.setItem('theme', 'dark')
  webview.guest.local.setItem('draft', 'hello world')

  const saved = await saveGuestStorageSnapshot({
    tabId: 'tab-round',
    storage,
    webview,
    updatedAt: 1_700_000_000_000,
  })
  check(saved.saved === true, 'round trip: the snapshot is stored')
  check(saved.keys === 2, 'round trip: both guest keys are counted')
  check(saved.bytes > 0, 'round trip: the serialized size is reported')

  const key = guestStorageKey('tab-round')
  check(key === GUEST_STORAGE_KEY_PREFIX + 'tab-round', 'round trip: the key carries the documented prefix')
  const snapshot = snapshotOf(storage.getItem(key))
  check(snapshot?.origin === 'http://127.0.0.1:3080', 'round trip: the snapshot records the guest origin')
  check(snapshot?.updatedAt === 1_700_000_000_000, 'round trip: the injected timestamp is stored')
  check(snapshot?.entries.theme === 'dark' && snapshot?.entries.draft === 'hello world', 'round trip: entries are stored verbatim')

  webview.guest.local.removeItem('theme')
  webview.guest.local.removeItem('draft')
  let reloads = 0
  const restored = await restoreGuestStorage({
    tabId: 'tab-round',
    storage,
    webview,
    reload: () => {
      reloads += 1
    },
  })
  check(restored.written === true && restored.keys === 2, 'round trip: both keys are written back')
  check(restored.reloaded === true && reloads === 1, 'round trip: one reload follows the restore')
  check(webview.guest.local.getItem('theme') === 'dark', 'round trip: the first key is back')
  check(webview.guest.local.getItem('draft') === 'hello world', 'round trip: the second key is back')
}

/** Recovery writes missing keys only and never overwrites a key the guest holds. */
async function missingKeysOnly(): Promise<void> {
  const storage = new FakeStorage()
  const webview = new FakeWebview()
  webview.guest.local.setItem('session', 'guest-value')
  storeSnapshot(storage, 'tab-missing', {
    origin: 'http://127.0.0.1:3080',
    entries: { session: 'snapshot-value', token: 'restored-token' },
    updatedAt: 1,
  })

  let reloads = 0
  const restored = await restoreGuestStorage({
    tabId: 'tab-missing',
    storage,
    webview,
    reload: () => {
      reloads += 1
    },
  })
  check(restored.written === true && restored.keys === 1, 'missing: only the missing key is written')
  check(restored.reloaded === true && reloads === 1, 'missing: a write triggers exactly one reload')
  check(webview.guest.local.getItem('session') === 'guest-value', 'missing: the key the guest already had is not overwritten')
  check(webview.guest.local.getItem('token') === 'restored-token', 'missing: the absent key is restored')

  const again = await restoreGuestStorage({
    tabId: 'tab-missing',
    storage,
    webview,
    reload: () => {
      reloads += 1
    },
  })
  check(again.written === false, 'missing: a guest without missing keys writes nothing')
  check(reloads === 1, 'missing: a guest without missing keys does not reload')
}

/** An SSH tunnel or WSL forwarding port changes between connections; the snapshot still applies. */
async function portChanges(): Promise<void> {
  const storage = new FakeStorage()
  const webview = new FakeWebview()
  webview.guest.origin = 'http://127.0.0.1:41000'
  storeSnapshot(storage, 'tab-port', {
    origin: 'http://127.0.0.1:3080',
    entries: { session: 'same-host-value' },
    updatedAt: 1,
  })

  let reloads = 0
  const restored = await restoreGuestStorage({
    tabId: 'tab-port',
    storage,
    webview,
    reload: () => {
      reloads += 1
    },
  })
  check(restored.written === true && restored.keys === 1, 'port: a changed local port still restores the snapshot')
  check(restored.reloaded === true && reloads === 1, 'port: the restoring document reloads once')
  check(restored.diagnostic === undefined, 'port: a matching host reports no diagnostic')
  check(webview.guest.local.getItem('session') === 'same-host-value', 'port: the key lands in the new port origin')
}

/** A different host is another target: the snapshot is reported, not written. */
async function hostChanges(): Promise<void> {
  const storage = new FakeStorage()
  const webview = new FakeWebview()
  webview.guest.origin = 'http://127.0.0.2:3080'
  storeSnapshot(storage, 'tab-host', {
    origin: 'http://127.0.0.1:3080',
    entries: { session: 'other-host-value' },
    updatedAt: 1,
  })

  let reloads = 0
  const restored = await restoreGuestStorage({
    tabId: 'tab-host',
    storage,
    webview,
    reload: () => {
      reloads += 1
    },
  })
  check(restored.written === false, 'host: a snapshot from another host is not written')
  check(restored.reloaded === false && reloads === 0, 'host: a refused snapshot does not reload')
  check(typeof restored.diagnostic === 'string' && restored.diagnostic.includes('127.0.0.2'), 'host: the diagnostic names the current host')
  check(webview.guest.local.getItem('session') === null, 'host: no key crosses into the new host')
}

/** A scheme change is a different target even on the same host. */
async function schemeChanges(): Promise<void> {
  const storage = new FakeStorage()
  const webview = new FakeWebview()
  webview.guest.origin = 'https://127.0.0.1:3080'
  storeSnapshot(storage, 'tab-scheme', {
    origin: 'http://127.0.0.1:3080',
    entries: { session: 'http-value' },
    updatedAt: 1,
  })

  const restored = await restoreGuestStorage({
    tabId: 'tab-scheme',
    storage,
    webview,
    reload: () => {
      check(false, 'scheme: a refused snapshot must not reload')
    },
  })
  check(restored.written === false && restored.reloaded === false, 'scheme: another scheme is not migrated')
  check(typeof restored.diagnostic === 'string', 'scheme: the refused snapshot is diagnosed')
  check(webview.guest.local.getItem('session') === null, 'scheme: no key crosses into the new scheme')
}

/** SnapshotSaveResult keeps the 256 KiB cap and leaves the earlier snapshot alone. */
async function oversized(): Promise<void> {
  const storage = new FakeStorage()
  const webview = new FakeWebview()
  storeSnapshot(storage, 'tab-big', {
    origin: 'http://127.0.0.1:3080',
    entries: { keep: 'previous' },
    updatedAt: 7,
  })
  webview.guest.local.setItem('huge', 'x'.repeat(GUEST_STORAGE_LIMIT_BYTES))

  const saved = await saveGuestStorageSnapshot({ tabId: 'tab-big', storage, webview })
  check(saved.saved === false, 'oversized: an over-limit snapshot is not stored')
  check(saved.bytes > GUEST_STORAGE_LIMIT_BYTES, 'oversized: the reported size exceeds the limit')
  check(typeof saved.diagnostic === 'string' && saved.diagnostic.includes(String(GUEST_STORAGE_LIMIT_BYTES)), 'oversized: one diagnostic names the limit')
  const kept = snapshotOf(storage.getItem(guestStorageKey('tab-big')))
  check(kept?.entries.keep === 'previous' && kept?.updatedAt === 7, 'oversized: the earlier snapshot is untouched')
}

/** The guest-side marker blocks the second restore and its reload. */
async function markerBlocksSecondReload(): Promise<void> {
  const storage = new FakeStorage()
  const webview = new FakeWebview()
  storeSnapshot(storage, 'tab-marker', {
    origin: 'http://127.0.0.1:3080',
    entries: { session: 'restored' },
    updatedAt: 1,
  })
  let reloads = 0
  const restore = (): Promise<{ written: boolean; reloaded: boolean }> =>
    restoreGuestStorage({
      tabId: 'tab-marker',
      storage,
      webview,
      reload: () => {
        reloads += 1
      },
    })

  const first = await restore()
  check(first.written === true && first.reloaded === true && reloads === 1, 'marker: the first restore writes and reloads')
  check(webview.guest.session.getItem(GUEST_STORAGE_MARKER_KEY) === '1', 'marker: the guest carries the restore marker')

  // The key is removed again so only the marker can stop the second pass.
  webview.guest.local.removeItem('session')
  const second = await restore()
  check(second.written === false && second.reloaded === false, 'marker: the reloaded document is skipped')
  check(reloads === 1, 'marker: the skipped document does not reload again')
  check(webview.guest.local.getItem('session') === null, 'marker: the skipped document writes nothing')

  // A fresh document has no marker and can restore the same snapshot again.
  const fresh = new FakeWebview()
  let freshReloads = 0
  const third = await restoreGuestStorage({
    tabId: 'tab-marker',
    storage,
    webview: fresh,
    reload: () => {
      freshReloads += 1
    },
  })
  check(third.written === true && freshReloads === 1, 'marker: a new guest document restores normally')
}

/** Removing one snapshot leaves every other tab's snapshot in place. */
async function removal(): Promise<void> {
  const storage = new FakeStorage()
  storeSnapshot(storage, 'tab-a', { origin: 'http://a.test', entries: { a: '1' }, updatedAt: 1 })
  storeSnapshot(storage, 'tab-b', { origin: 'http://b.test', entries: { b: '2' }, updatedAt: 2 })

  removeGuestStorageSnapshot({ tabId: 'tab-a', storage })
  check(storage.getItem(guestStorageKey('tab-a')) === null, 'remove: the addressed snapshot is deleted')
  check(storage.getItem(guestStorageKey('tab-b')) !== null, 'remove: another tab snapshot survives')
  removeGuestStorageSnapshot({ tabId: 'tab-a', storage })
  check(storage.getItem(guestStorageKey('tab-b')) !== null, 'remove: removing a missing snapshot is a no-op')

  const denied = new FakeStorage()
  denied.removeItem = (): void => {
    throw new Error('storage denied')
  }
  let threw = false
  try {
    removeGuestStorageSnapshot({ tabId: 'tab-b', storage: denied })
  } catch {
    threw = true
  }
  check(threw === false, 'remove: a refused removal is swallowed')
}

/** An unreadable guest never throws; it reports one diagnostic and writes nothing. */
async function unavailableGuest(): Promise<void> {
  const storage = new FakeStorage()
  const destroyed = new FakeWebview()
  destroyed.fail = true

  const saved = await saveGuestStorageSnapshot({ tabId: 'tab-down', storage, webview: destroyed })
  check(saved.saved === false && saved.keys === 0, 'unavailable: a rejecting guest stores nothing')
  check(typeof saved.diagnostic === 'string' && saved.diagnostic.length > 0, 'unavailable: the save reports one diagnostic')

  const empty = new FakeWebview()
  empty.executeJavaScript = (): Promise<unknown> => Promise.resolve(undefined)
  const invalid = await saveGuestStorageSnapshot({ tabId: 'tab-down', storage, webview: empty })
  check(invalid.saved === false, 'unavailable: an unusable read result stores nothing')
  check(storage.getItem(guestStorageKey('tab-down')) === null, 'unavailable: no snapshot key is created')

  const noSnapshot = await restoreGuestStorage({
    tabId: 'tab-none',
    storage,
    webview: new FakeWebview(),
    reload: () => {
      check(false, 'unavailable: no snapshot must not reload')
    },
  })
  check(noSnapshot.written === false && noSnapshot.reloaded === false, 'unavailable: a tab without a snapshot restores nothing')
  check(typeof noSnapshot.diagnostic === 'string', 'unavailable: the missing snapshot is diagnosed')
}

type Listener = (event: Record<string, unknown>) => void

/** One fake DOM element with just the surface the view layer touches. */
class WiringElement {
  readonly tag: string
  readonly attrs = new Map<string, string>()
  readonly children: WiringElement[] = []
  readonly listeners = new Map<string, Listener[]>()
  hidden = false
  textContent = ''
  scrollTop = 0
  scrollHeight = 0
  loading = false
  focused = false
  readonly loadedUrls: string[] = []
  reloads = 0
  parent: WiringElement | undefined
  guest: WiringGuest | undefined
  /** When true, `executeJavaScript` never settles. */
  hang = false
  /** When true, the snapshot read rejects. */
  failReads = false
  /** Number of `executeJavaScript` calls started. */
  calls = 0

  constructor(tag: string) {
    this.tag = tag
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value))
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name)
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null
  }

  append(...nodes: WiringElement[]): void {
    for (const node of nodes) {
      node.remove()
      node.parent = this
      this.children.push(node)
    }
  }

  remove(): void {
    const parent = this.parent
    if (parent === undefined) return
    parent.children.splice(parent.children.indexOf(this), 1)
    this.parent = undefined
  }

  /** Only the `webview` tag query the view layer issues is supported. */
  querySelectorAll(selector: string): WiringElement[] {
    const found: WiringElement[] = []
    const walk = (node: WiringElement): void => {
      for (const child of node.children) {
        if (selector === 'webview' && child.tag === 'webview') found.push(child)
        walk(child)
      }
    }
    walk(this)
    return found
  }

  addEventListener(type: string, listener: Listener, options?: { once?: boolean }): void {
    const wrapped: Listener = (event) => {
      if (options?.once === true) {
        const list = this.listeners.get(type) ?? []
        this.listeners.set(type, list.filter((candidate) => candidate !== wrapped))
      }
      listener(event)
    }
    const list = this.listeners.get(type) ?? []
    list.push(wrapped)
    this.listeners.set(type, list)
  }

  dispatch(type: string, extra: Record<string, unknown> = {}): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ type, ...extra })
  }

  focus(): void {
    this.focused = true
  }

  loadURL(url: string): Promise<void> {
    this.loadedUrls.push(url)
    return Promise.resolve()
  }

  reload(): void {
    this.reloads += 1
  }

  isLoading(): boolean {
    return this.loading
  }

  executeJavaScript(code: string): Promise<unknown> {
    this.calls += 1
    if (this.hang) return new Promise<unknown>(() => {})
    if (this.failReads && code.includes('readGuestStorage')) return Promise.reject(new Error('guest destroyed'))
    const guest = this.guest
    if (guest === undefined) return Promise.resolve(undefined)
    const run = new Function('window', 'location', `return (${code})`)
    const result: unknown = run(guest.scope, { origin: guest.origin })
    return Promise.resolve(result)
  }
}

/** One fake guest document: its own localStorage, sessionStorage, and origin. */
class WiringGuest {
  readonly local = new FakeStorage()
  readonly session = new FakeStorage()
  readonly scope = { localStorage: this.local, sessionStorage: this.session }
  origin = 'http://127.0.0.1:3080'
}

/** One recorded timer. */
interface WiringTimer {
  readonly callback: () => void
  readonly delay: number
}

/** Fake window timers, so the test drives the periodic save and the flush deadline. */
class WiringWindow {
  readonly intervals = new Map<number, WiringTimer>()
  readonly timeouts = new Map<number, WiringTimer>()
  private nextTimer = 1

  setInterval(callback: () => void, delay = 0): number {
    const id = this.nextTimer
    this.nextTimer += 1
    this.intervals.set(id, { callback, delay })
    return id
  }

  clearInterval(id: number): void {
    this.intervals.delete(id)
  }

  setTimeout(callback: () => void, delay = 0): number {
    const id = this.nextTimer
    this.nextTimer += 1
    this.timeouts.set(id, { callback, delay })
    return id
  }

  clearTimeout(id: number): void {
    this.timeouts.delete(id)
  }

  /** Run only the guest-storage snapshot interval. */
  fireStorageInterval(): void {
    for (const entry of [...this.intervals.values()]) {
      if (entry.delay === GUEST_STORAGE_SAVE_INTERVAL_MS) entry.callback()
    }
  }

  /** Run every pending timeout once, oldest first. */
  fireTimeouts(): void {
    const pending = [...this.timeouts.values()]
    this.timeouts.clear()
    for (const entry of pending) entry.callback()
  }
}

/** The fake document the view and title layers read. */
class WiringDocument {
  title = '本机标题'
  readonly body = new WiringElement('body')
  readonly documentElement = new WiringElement('html')
  readonly created: WiringElement[] = []

  createElement(tag: string): WiringElement {
    const element = new WiringElement(tag)
    this.created.push(element)
    return element
  }

  querySelectorAll(_selector: string): WiringElement[] {
    return []
  }
}

/** An inert `MutationObserver`: the title layer only needs its start/stop API. */
class WiringMutationObserver {
  constructor(_listener: () => void) {}
  observe(): void {}
  disconnect(): void {}
}

interface WiringDom {
  readonly document: WiringDocument
  readonly window: WiringWindow
  readonly storage: FakeStorage
}

/** Install the fake document/window/storage globals the view layer reads. */
function installWiringDom(): WiringDom {
  const document = new WiringDocument()
  const window = new WiringWindow()
  const storage = new FakeStorage()
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true, writable: true })
  Object.defineProperty(globalThis, 'window', { value: window, configurable: true, writable: true })
  Object.defineProperty(globalThis, 'MutationObserver', {
    value: WiringMutationObserver,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true })
  return { document, window, storage }
}

/** Let pending promise continuations run. */
async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

/** Wait until `condition` holds (bounded), asserting it eventually does. */
async function until(condition: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (condition()) return
    await tick()
  }
  check(false, label)
}

/** Mount one remote tab through the real view layer and drive it to a ready target. */
async function mountReadyGuest(): Promise<{
  view: RemoteView
  webview: WiringElement
  guest: WiringGuest
  window: WiringWindow
  storage: FakeStorage
}> {
  const { document, window, storage } = installWiringDom()
  let lease = 1
  const bridge = {
    acquire: (): Promise<{ lease: string; partition: string }> =>
      Promise.resolve({ lease: `lease-${lease++}`, partition: 'in-memory' }),
    release: (): Promise<void> => Promise.resolve(),
  }
  const view = createRemoteView(bridge)
  view.activate('a')
  view.show('a', { account: 'desktop-tabs:a', url: 'http://127.0.0.1:3080/?token=t', title: 'A' })
  await tick()
  const webview = document.created.find((element) => element.tag === 'webview')
  check(webview !== undefined, 'wiring: the guest mounts')
  if (webview === undefined) throw new Error('the fake view mounted no guest')
  const guest = new WiringGuest()
  webview.guest = guest
  webview.dispatch('dom-ready')
  await tick()
  webview.dispatch('dom-ready')
  await tick()
  await tick()
  return { view, webview, guest, window, storage }
}

/** A ready guest is snapshotted on the documented interval. */
async function periodicSave(): Promise<void> {
  const { view, guest, window, storage } = await mountReadyGuest()
  guest.local.setItem('periodic', 'written')
  const interval = [...window.intervals.values()].find((entry) => entry.delay === GUEST_STORAGE_SAVE_INTERVAL_MS)
  check(interval !== undefined, 'periodic: the ready guest schedules a snapshot interval')
  window.fireStorageInterval()
  await tick()
  await tick()
  const snapshot = snapshotOf(storage.getItem(guestStorageKey('a')))
  check(snapshot?.entries.periodic === 'written', 'periodic: the tick stores the guest storage')
  view.dispose()
  check(window.intervals.size === 0, 'periodic: dispose clears every timer')
}

/** Two ticks never start a second save while the first one is in flight. */
async function saveDoesNotOverlap(): Promise<void> {
  const { view, webview, guest, window } = await mountReadyGuest()
  guest.local.setItem('overlap', 'value')
  const before = webview.calls
  webview.hang = true
  window.fireStorageInterval()
  window.fireStorageInterval()
  await tick()
  check(webview.calls - before === 1, 'overlap: a second tick joins the write in flight')
  view.dispose()
}

/** A restart destroys the guest after a bounded flush, keeping the last write. */
async function teardownFlush(): Promise<void> {
  const { view, webview, guest, storage } = await mountReadyGuest()
  guest.local.setItem('late', 'kept')
  let attachedDuringRead = false
  const original = webview.executeJavaScript.bind(webview)
  webview.executeJavaScript = (code: string): Promise<unknown> => {
    if (code.includes('readGuestStorage') && webview.parent !== undefined) attachedDuringRead = true
    return original(code)
  }
  view.open('a', 'A')
  await until(() => webview.parent === undefined, 'teardown: the guest is destroyed after the flush')
  check(attachedDuringRead, 'teardown: the snapshot read runs before the guest is detached')
  const snapshot = snapshotOf(storage.getItem(guestStorageKey('a')))
  check(snapshot?.entries.late === 'kept', 'teardown: the pre-destroy flush stores the latest write')
  view.dispose()
}

/** A rejected flush write does not block the teardown. */
async function flushFailureDoesNotBlock(): Promise<void> {
  const { view, webview } = await mountReadyGuest()
  webview.failReads = true
  view.open('a', 'A')
  await until(() => webview.parent === undefined, 'flush failure: the teardown still completes')
  check(webview.parent === undefined, 'flush failure: the guest is gone')
  view.dispose()
}

/** A hung flush is cut off at the documented deadline and the teardown continues. */
async function flushTimeoutDoesNotBlock(): Promise<void> {
  const { view, webview, window } = await mountReadyGuest()
  webview.hang = true
  view.open('a', 'A')
  await tick()
  await tick()
  check(webview.parent !== undefined, 'timeout: the guest stays attached while the flush waits')
  const deadline = [...window.timeouts.values()].find((entry) => entry.delay === GUEST_STORAGE_FLUSH_TIMEOUT_MS)
  check(deadline !== undefined, 'timeout: the flush arms the documented deadline')
  window.fireTimeouts()
  await tick()
  await tick()
  check(webview.parent === undefined, 'timeout: the deadline lets the teardown finish')
  view.dispose()
}

/** Closing a tab deletes its snapshot after the teardown flush, not before it. */
async function unloadDeletesSnapshotAfterFlush(): Promise<void> {
  const { view, webview, guest, storage } = await mountReadyGuest()
  guest.local.setItem('closing', 'value')
  view.unload('a')
  check(view.hasGuest('a') === false, 'remove: a flushing teardown no longer reports a live guest')
  view.removeStoredState('a')
  await until(() => webview.parent === undefined, 'remove: the closing tab tears its guest down')
  await tick()
  check(storage.getItem(guestStorageKey('a')) === null, 'remove: the snapshot is deleted after the teardown flush')
  view.dispose()
}

await roundTrip()
await missingKeysOnly()
await portChanges()
await hostChanges()
await schemeChanges()
await oversized()
await markerBlocksSecondReload()
await removal()
await unavailableGuest()
await periodicSave()
await saveDoesNotOverlap()
await teardownFlush()
await flushFailureDoesNotBlock()
await flushTimeoutDoesNotBlock()
await unloadDeletesSnapshotAfterFlush()

if (failures > 0) {
  console.error(`guest-storage: ${failures} assertion(s) failed`)
  process.exitCode = 1
} else {
  console.log('guest-storage: all assertions passed')
}
