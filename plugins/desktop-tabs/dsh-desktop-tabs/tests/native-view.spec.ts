/**
 * Regression test for the main-process tab view layer (`src/client/native-view.ts`).
 *
 * The layer has no `<webview>` element to bind relays to: notifications arrive
 * over `dsh-tabs:notify`, image context menus over `dsh-tabs:context-menu`, and
 * the view's page is reached through `dsh-tabs:execute`. This test drives those
 * bridge events against a minimal fake DOM and asserts the application-document
 * surface they produce: a played notification, an image menu whose item copies
 * the captured PNG, and the focus hand-back after the menu closes.
 *
 * Runs under plain Node (type stripping) as one in-process script — no test
 * runner and no child processes. The fake document is the small subset the
 * native layer, the window-title layer, and the image menu touch.
 *
 * Run: `node tests/native-view.spec.ts`
 */
import { createNativeRemoteView } from '../src/client/native-view.ts'
import { CLIPBOARD_SHIM_SOURCE } from '../src/client/clipboard-relay.ts'
import { NOTIFY_SHIM_SOURCE } from '../src/client/notify-relay.ts'
import { createOverlayGate } from '../src/client/overlay-gate.ts'
import type { DesktopTabViewsBridge } from '../src/client/bridge.ts'

let failures = 0
/** @returns whether the assertion held; counts a mismatch as a failure. */
function check(condition: unknown, label: string): void {
  if (condition) return
  failures += 1
  console.error(`FAIL: ${label}`)
}

type Listener = (event: Record<string, unknown>) => void

/** One fake DOM element with the state and methods the layer touches. */
class FakeElement {
  readonly tag: string
  readonly attrs = new Map<string, string>()
  readonly children: FakeElement[] = []
  readonly listeners = new Map<string, Listener[]>()
  readonly style: Record<string, string> = {}
  hidden = false
  textContent = ''
  disabled = false
  scrollTop = 0
  scrollHeight = 0
  offsetWidth = 0
  offsetHeight = 0
  focused = false
  parent: FakeElement | undefined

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

  append(...nodes: FakeElement[]): void {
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

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(type, list.filter((candidate) => candidate !== listener))
  }

  dispatch(type: string, extra: Record<string, unknown> = {}): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ type, target: this, ...extra })
  }

  focus(): void {
    this.focused = true
  }

  contains(node: unknown): boolean {
    return node === this || this.children.some((child) => child.contains(node))
  }

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return this.tag === 'div' && this.attrs.has('data-dsh-desktop-tabs-surface')
      ? { left: 10, top: 20, width: 300, height: 200 }
      : { left: 0, top: 0, width: 96, height: 32 }
  }
}

/** Counts and stops recorded by the fake title observer. */
class FakeMutationObserver {
  static instances: FakeMutationObserver[] = []
  readonly listener: () => void
  disconnected = false
  constructor(listener: () => void) {
    this.listener = listener
    FakeMutationObserver.instances.push(this)
  }
  observe(): void {}
  disconnect(): void {
    this.disconnected = true
  }
}

/** Everything the layer reads from the fake document and window. */
interface FakeDom {
  readonly document: {
    title: string
    body: FakeElement
    documentElement: FakeElement
    createElement(tag: string): FakeElement
    addEventListener(type: string, listener: Listener): void
    removeEventListener(type: string, listener: Listener): void
  }
  readonly window: {
    innerWidth: number
    innerHeight: number
    addEventListener(type: string, listener: Listener): void
    removeEventListener(type: string, listener: Listener): void
    focus(): void
    setInterval(callback: Listener): number
    clearInterval(id: number): void
    setTimeout(callback: Listener, ms?: number): number
    clearTimeout(id: number): void
  }
}

/** Install the fake DOM globals the layer expects. */
function installFakeDom(): FakeDom {
  const documentElement = new FakeElement('html')
  const body = new FakeElement('body')
  const document = {
    title: '本机标题',
    body,
    documentElement,
    createElement: (tag: string): FakeElement => new FakeElement(tag),
    addEventListener: (): void => {},
    removeEventListener: (): void => {},
  }
  let nextTimer = 1
  const window = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: (): void => {},
    removeEventListener: (): void => {},
    focus: (): void => {},
    setInterval: (): number => {
      const id = nextTimer
      nextTimer += 1
      return id
    },
    clearInterval: (): void => {},
    setTimeout: (): number => {
      const id = nextTimer
      nextTimer += 1
      return id
    },
    clearTimeout: (): void => {},
  }
  ;(globalThis as unknown as { document: unknown }).document = document
  ;(globalThis as unknown as { window: unknown }).window = window
  ;(globalThis as unknown as { MutationObserver: unknown }).MutationObserver = FakeMutationObserver
  return { document, window }
}

/** The fake bridge surface `DesktopTabViewsBridge`. */
interface FakeBridge {
  created: { tabId: string; url: string; notifyShim?: string; clipboardShim?: string }[]
  shown: string[]
  hidden: string[]
  destroyed: string[]
  focused: string[]
  executed: { tabId: string; code: string }[]
  notify(listener: (event: { tabId: string; payload: { kind: 'notify'; title: string; body?: string } }) => void): void
  contextMenu(listener: (event: {
    tabId: string
    params: { x: number; y: number; mediaType?: string; srcURL?: string }
    x: number
    y: number
  }) => void): void
  bridge: Record<string, unknown>
  stops: { notify: boolean; contextMenu: boolean }
}

/** Build the fake bridge and its event injectors. */
function fakeBridge(image: string | null): FakeBridge {
  const fake: FakeBridge = {
    created: [],
    shown: [],
    hidden: [],
    destroyed: [],
    focused: [],
    executed: [],
    stops: { notify: false, contextMenu: false },
    notify: () => {},
    contextMenu: () => {},
    bridge: {},
  }
  const bridge = {
    create: async (request: { tabId: string; url: string; notifyShim?: string; clipboardShim?: string }) => {
      fake.created.push(request)
      return { ok: true }
    },
    setBounds: async () => {},
    show: async (tabId: string) => { fake.shown.push(tabId) },
    hide: async (tabId: string) => { fake.hidden.push(tabId) },
    destroy: async (tabId: string) => { fake.destroyed.push(tabId) },
    focus: async (tabId: string) => { fake.focused.push(tabId) },
    execute: async (tabId: string, code: string) => {
      fake.executed.push({ tabId, code })
      return image
    },
    onTitle: () => () => {},
    onNotify: (listener: Parameters<FakeBridge['notify']>[0]) => {
      fake.notify = listener
      return () => { fake.stops.notify = true }
    },
    onContextMenu: (listener: Parameters<FakeBridge['contextMenu']>[0]) => {
      fake.contextMenu = listener
      return () => { fake.stops.contextMenu = true }
    },
  }
  fake.bridge = bridge
  return fake
}

/** Let pending promise continuations run. */
async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

/** @returns the surface element of one tab. */
function surfaceOf(view: { element: HTMLElement }, id: string): FakeElement | undefined {
  return (view.element as unknown as FakeElement).children
    .find((child) => child.getAttribute('data-dsh-desktop-tabs-surface') === id)
}

/** @returns the open image menu root, if any. */
function menuOf(document: FakeDom['document']): FakeElement | undefined {
  return document.body.children.find((child) => child.getAttribute('data-dsh-desktop-tabs-image-menu') !== null)
}

/** @returns the menu's copy button, if a menu is open. */
function copyItemOf(document: FakeDom['document']): FakeElement | undefined {
  return menuOf(document)?.children.find((child) => child.getAttribute('data-dsh-desktop-tabs-image-menu-copy') !== null)
}

const PNG = 'data:image/png;base64,iVBORw0KGgo='

/* ── overlay gate: one suspension per open/close run ────────── */
{
  const calls: string[] = []
  let activeTab: string | undefined = 't'
  const gate = createOverlayGate({
    suspend: (id: string) => { calls.push(`suspend:${id}`) },
    resume: (id: string) => { calls.push(`resume:${id}`) },
  }, () => activeTab)
  gate.set('menu', true)
  gate.set('panel', true)
  check(calls.join(',') === 'suspend:t', 'the first overlay suspends the active tab once')
  gate.set('menu', false)
  check(calls.join(',') === 'suspend:t', 'closing one of two overlays keeps the view suspended')
  gate.set('panel', false)
  check(calls.at(-1) === 'resume:t', 'the last overlay resumes the active tab')
  // No remote tab is shown when the overlay opens: the later activation asks the
  // gate to sync, so the view that appears under the overlay stays hidden too.
  calls.length = 0
  activeTab = undefined
  gate.set('menu', true)
  check(calls.length === 0, 'an overlay over the local tab suspends nothing')
  activeTab = 'u'
  gate.sync()
  check(calls.join(',') === 'suspend:u', 'a tab activated under the overlay is suspended')
  gate.set('menu', false)
  check(calls.at(-1) === 'resume:u', 'closing the overlay resumes the tab that is active now')
  // A tab switch while the overlay stays open must not resume early or attach
  // the wrong tab; the resume names the tab that is active at close time.
  calls.length = 0
  activeTab = 't'
  gate.set('menu', true)
  activeTab = 'u'
  gate.sync()
  check(calls.join(',') === 'suspend:t', 'switching tabs while suspended keeps the single suspension')
  gate.set('menu', false)
  check(calls.at(-1) === 'resume:u', 'the resume follows the active tab after a switch')
}

const { document } = installFakeDom()
const fake = fakeBridge(PNG)
const view = createNativeRemoteView(fake.bridge as unknown as DesktopTabViewsBridge)
const shownNotifications: { title: string; options: Record<string, unknown> }[] = []
const written: unknown[] = []

// The app document replays payloads through its own Notification.
const priorNotification = globalThis.Notification
class FakeNotification {
  static permission = 'granted'
  readonly title: string
  readonly options: Record<string, unknown>
  onclick: (() => void) | null = null
  constructor(title: string, options: Record<string, unknown>) {
    this.title = title
    this.options = options
    shownNotifications.push({ title, options })
  }
  close(): void {}
}
;(globalThis as unknown as { Notification: unknown }).Notification = FakeNotification
// The image menu's write path needs a ClipboardItem constructor, a clipboard
// object, and fetch for the data URL.
const priorFetch = globalThis.fetch
const priorClipboardItem = (globalThis as { ClipboardItem?: unknown }).ClipboardItem
;(globalThis as unknown as { fetch: unknown }).fetch = async () => ({ blob: async () => ({ size: 8 }) })
;(globalThis as unknown as { ClipboardItem: unknown }).ClipboardItem = class {
  readonly items: Record<string, unknown>
  constructor(items: Record<string, unknown>) {
    this.items = items
  }
}
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { clipboard: { write: async (items: unknown) => { written.push(items) } } },
})

view.activate('t')
view.show('t', { account: 'desktop-tabs:t', url: 'http://remote.test/', title: 'T' })
await tick()

check(fake.created.length === 1, 'create called once')
check(fake.created[0]?.tabId === 't', 'create carries the tab id')
check(fake.created[0]?.notifyShim === NOTIFY_SHIM_SOURCE, 'create carries the notification shim')
check(fake.created[0]?.clipboardShim === CLIPBOARD_SHIM_SOURCE, 'create carries the clipboard write fallback')
check(surfaceOf(view, 't') !== undefined, 'the tab surface exists')
check(fake.shown.includes('t'), 'the active view was attached')
check(fake.focused.length === 0, 'no focus hand-back yet')

/* ── notification relay ─────────────────────────────────────── */
fake.notify({ tabId: 't', payload: { kind: 'notify', title: '完成任务', body: '远端输出' } })
check(shownNotifications.length === 1, 'one notification played')
check(shownNotifications[0]?.title === '完成任务', 'played title matches')
check(shownNotifications[0]?.options.body === '远端输出', 'played body matches')
fake.notify({ tabId: 'gone', payload: { kind: 'notify', title: '忽略' } })
check(shownNotifications.length === 1, 'a closed tab notification is ignored')

/* ── image context menu ─────────────────────────────────────── */
fake.contextMenu({
  tabId: 't',
  params: { x: 17, y: 23, mediaType: 'image', srcURL: 'http://remote.test/pic.png' },
  x: 110,
  y: 120,
})
const menu = menuOf(document)
check(menu !== undefined, 'the image menu opened in the application document')
check(menu?.getAttribute('role') === 'menu', 'the menu carries the menu role')
const item = copyItemOf(document)
check(item !== undefined, 'the menu has its copy item')
check(fake.executed.length === 1, 'the capture script ran in the view')
check(fake.executed[0]?.tabId === 't', 'the capture targets the menu tab')
check(fake.executed[0]?.code.includes('captureGuestImage') === true, 'the capture script is the shared one')
check(fake.executed[0]?.code.includes('(17, 23, "http://remote.test/pic.png")') === true, 'the capture uses the view points')
check(fake.hidden.includes('t'), 'the covered view is detached while the menu opens')

item?.dispatch('click')
await tick()
check(written.length === 1, 'the copy item wrote to the clipboard')
check(menuOf(document) === undefined, 'a successful copy closes the menu')
check(fake.shown.filter((id) => id === 't').length === 2, 'closing the menu reattaches the covered view')
check(fake.focused.includes('t'), 'closing the menu hands focus back to the view')

/* ── only image menus are forwarded ─────────────────────────── */
fake.contextMenu({
  tabId: 't',
  params: { x: 1, y: 2, mediaType: 'text', srcURL: '' },
  x: 3,
  y: 4,
})
check(menuOf(document) === undefined, 'a non-image context menu is ignored')
check(fake.hidden.length === 1, 'a non-image context menu leaves the view attached')

/* ── application-document overlay suspension ────────────────── */
view.suspend('t')
check(fake.hidden.filter((id) => id === 't').length === 2, 'suspend detaches the active view')
view.suspend('t')
check(fake.hidden.filter((id) => id === 't').length === 2, 'a repeated suspend is a state marker, not another hide')
await tick()
view.resume('t')
check(fake.shown.filter((id) => id === 't').length === 3, 'resume reattaches the active view')
view.resume('t')
check(fake.shown.filter((id) => id === 't').length === 3, 'a repeated resume attaches nothing')

// A tab switch while an overlay is open must never attach the new tab under the
// overlay; the matching resume follows whichever tab is active then.
view.activate('u')
view.show('u', { account: 'desktop-tabs:u', url: 'http://remote.test/u', title: 'U' })
await tick()
check(fake.created.some((request) => request.tabId === 'u'), 'the second tab view was created')
check(fake.shown.includes('u'), 'the second tab attached while no overlay was open')
view.suspend('u')
check(fake.hidden.filter((id) => id === 'u').length === 1, 'suspending hides the second tab')
const shownBeforeSwitch = fake.shown.length
view.activate('t')
await tick()
check(fake.shown.length === shownBeforeSwitch, 'switching tabs under an overlay attaches no view')
check(fake.hidden.filter((id) => id === 'u').length === 1, 'the previous tab stays detached')
view.resume('t')
await tick()
check(fake.shown.at(-1) === 't', 'resume attaches the tab that is active now, not the suspended one')
check(fake.focused.at(-1) === 't', 'resume hands focus to that tab')

// A guest that finishes creating while the overlay is open waits for `resume`
// instead of appearing above the overlay.
view.suspend('u')
view.activate('u')
const shownBeforeCreate = fake.shown.length
view.show('u', { account: 'desktop-tabs:u', url: 'http://remote.test/u2', title: 'U' })
await tick()
check(fake.created.at(-1)?.tabId === 'u', 'a view created under the overlay is still created')
check(fake.shown.length === shownBeforeCreate, 'a view created under the overlay is not attached')
view.resume('u')
await tick()
check(fake.shown.at(-1) === 'u', 'resume attaches the view created under the overlay')

/* ── dispose releases both relay subscriptions ──────────────── */
view.suspend('u')
const shownBeforeDispose = fake.shown.length
view.dispose()
check(fake.stops.notify, 'notify subscription disposed')
check(fake.stops.contextMenu, 'context-menu subscription disposed')
check(fake.destroyed.includes('t') && fake.destroyed.includes('u'), 'dispose destroys every view')
view.resume('u')
check(fake.shown.length === shownBeforeDispose, 'resume after dispose never reattaches a view')

// Restore the globals this test replaced.
;(globalThis as unknown as { Notification: unknown }).Notification = priorNotification
;(globalThis as unknown as { fetch: unknown }).fetch = priorFetch
;(globalThis as unknown as { ClipboardItem: unknown }).ClipboardItem = priorClipboardItem

if (failures > 0) {
  console.error(`native-view: ${failures} assertion(s) failed`)
  process.exitCode = 1
} else {
  console.log('native-view: all assertions passed')
}
