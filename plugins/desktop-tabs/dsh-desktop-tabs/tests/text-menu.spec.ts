/**
 * Tests of the remote-guest text/edit context menu (`src/client/text-menu.ts`).
 *
 * Runs under plain Node (type stripping) with a minimal fake document/window:
 * elements carry attributes, children, style, listeners, a layout rectangle, and
 * the focus/disabled surface the shared popup drives. Every transition is
 * asserted directly; no timers or browser are involved.
 *
 * Run: `node tests/text-menu.spec.ts`
 */

import { createTextContextMenu, textMenuEntries, TEXT_MENU_ATTR } from '../src/client/text-menu.ts'

let failures = 0
/** @returns whether the assertion held; counts a mismatch as a failure. */
function check(condition: unknown, label: string): void {
  if (condition) return
  failures += 1
  console.error(`FAIL: ${label}`)
}

type Listener = (event: Record<string, unknown>) => void

class FakeEventTarget {
  readonly listeners = new Map<string, Listener[]>()

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type)
    if (list === undefined) return
    const index = list.indexOf(listener)
    if (index >= 0) list.splice(index, 1)
  }

  dispatch(type: string, extra: Record<string, unknown> = {}): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ type, target: this, ...extra })
  }

  listenerCount(): number {
    let total = 0
    for (const list of this.listeners.values()) total += list.length
    return total
  }
}

class FakeElement extends FakeEventTarget {
  readonly tag: string
  readonly doc: FakeDocument
  readonly attrs = new Map<string, string>()
  readonly children: FakeElement[] = []
  readonly style: Record<string, string> = {}
  readonly layout = { left: 0, top: 0, width: 120, height: 34 }
  parent: FakeElement | undefined
  textContent = ''
  disabled = false
  focused = false
  tabIndex = 0

  constructor(tag: string, doc: FakeDocument) {
    super()
    this.tag = tag
    this.doc = doc
  }

  setAttribute(name: string, value: string): void { this.attrs.set(name, String(value)) }
  removeAttribute(name: string): void { this.attrs.delete(name) }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null }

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

  contains(node: unknown): boolean {
    let current = node as FakeElement | undefined
    while (current !== undefined) {
      if (current === this) return true
      current = current.parent
    }
    return false
  }

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { ...this.layout }
  }

  get offsetWidth(): number { return this.layout.width }
  get offsetHeight(): number { return this.layout.height }

  focus(): void {
    this.focused = true
    this.doc.activeElement = this
  }
}

class FakeDocument extends FakeEventTarget {
  readonly body = new FakeElement('body', this)
  readonly documentElement = new FakeElement('html', this)
  activeElement: FakeElement | undefined

  createElement(tag: string): FakeElement { return new FakeElement(tag, this) }
  querySelector(): FakeElement | null { return null }
  querySelectorAll(): FakeElement[] { return [] }
}

class FakeWindow extends FakeEventTarget {
  innerWidth = 800
  innerHeight = 600
}

interface FakeDom {
  readonly document: FakeDocument
  readonly window: FakeWindow
}

function installFakeDom(): FakeDom {
  const document = new FakeDocument()
  const window = new FakeWindow()
  const scope = globalThis as unknown as Record<string, unknown>
  scope.document = document
  scope.window = window
  return { document, window }
}

/** The open text menu root, or undefined while closed. */
function menuRoot(document: FakeDocument): FakeElement | undefined {
  return document.body.children.find((child) => child.getAttribute(TEXT_MENU_ATTR) !== null)
}

/** @returns the menu item carrying one accessible label. */
function item(root: FakeElement | undefined, label: string): FakeElement | undefined {
  return root?.children.find((child) => child.getAttribute('aria-label') === label)
}

/** @returns the labels of every selectable item, in order. */
function labels(entries: ReturnType<typeof textMenuEntries>): string[] {
  return entries.flatMap((entry) => ('separator' in entry ? [] : [entry.label]))
}

/** Entry construction mirrors the primary window's native edit/copy menu. */
function entries(): void {
  const editable = textMenuEntries({
    x: 0, y: 0, editable: true, selectionText: 'abc',
    flags: { canUndo: true, canRedo: true, canCut: true, canCopy: true, canPaste: true, canSelectAll: true },
  })
  check(editable.length === 8, 'entries: editable content gets eight rows including two separators')
  check(editable[2] !== undefined && 'separator' in editable[2], 'entries: undo/redo are separated from the clipboard group')
  check(editable[6] !== undefined && 'separator' in editable[6], 'entries: select-all is separated from the clipboard group')
  check(labels(editable).join('|') === '撤销|重做|剪切|复制|粘贴|全选', 'entries: editable labels follow the native roles')

  const disabled = textMenuEntries({ x: 0, y: 0, editable: true, selectionText: '', flags: {} })
  check(disabled.flatMap((entry) => ('separator' in entry ? [] : [entry.disabled === true])).every(Boolean), 'entries: missing flags disable every command')

  const selection = textMenuEntries({ x: 0, y: 0, editable: false, selectionText: 'selected' })
  check(selection.length === 1 && labels(selection).join('|') === '复制', 'entries: a plain selection offers copy only')
  check(selection[0] !== undefined && 'separator' in selection[0] === false && selection[0].disabled === false, 'entries: a plain selection copies by default')

  const refused = textMenuEntries({ x: 0, y: 0, editable: false, selectionText: 'selected', flags: { canCopy: false } })
  check(refused[0] !== undefined && 'separator' in refused[0] === false && refused[0].disabled === true, 'entries: canCopy false disables the copy item')

  check(textMenuEntries({ x: 0, y: 0, editable: false, selectionText: '' }).length === 0, 'entries: an empty non-editable selection offers nothing')
}

/** Opening, activation, dismissal, focus return, and disposal. */
function menuLifecycle(): void {
  const { document } = installFakeDom()
  const events: string[] = []
  const menu = createTextContextMenu({
    perform: (action): void => { events.push(`perform:${action}`) },
    onClosed: (): void => { events.push('closed') },
  })

  check(menu.open({ x: 790, y: 590, editable: false, selectionText: 'copy me' }) === true, 'open: a selection opens the menu')
  const root = menuRoot(document)
  check(root !== undefined, 'open: the application document holds the menu')
  check(root?.getAttribute('role') === 'menu' && root?.getAttribute('aria-label') === '文本操作', 'open: the root is an accessible menu')
  check(root?.style.left === '676px' && root?.style.top === '562px', 'open: the point is clamped into the viewport')
  check(root?.children.length === 1 && root?.children[0]?.getAttribute('aria-label') === '复制', 'open: the selection menu has one copy item')
  check(root?.children[0]?.focused === true, 'open: the first enabled item takes focus')
  check(document.listenerCount() === 2, 'open: document listeners cover pointer and keys')

  root?.children[0]?.dispatch('click')
  check(menuRoot(document) === undefined, 'select: activating an item closes the menu')
  check(events.join(',') === 'closed,perform:copy', 'select: focus returns before the command runs')

  events.length = 0
  menu.open({ x: 10, y: 10, editable: true, selectionText: '', flags: { canPaste: true } })
  const editableRoot = menuRoot(document)
  check(editableRoot?.children.length === 8, 'open: editable content gets the full edit menu')
  check(item(editableRoot, '撤销')?.disabled === true, 'open: a missing canUndo disables undo')
  check(item(editableRoot, '粘贴')?.disabled === false, 'open: canPaste enables paste')
  check(item(editableRoot, '复制')?.disabled === true, 'open: a missing canCopy disables copy')
  check(item(editableRoot, '撤销')?.focused !== true, 'open: a disabled item never takes focus')

  item(editableRoot, '撤销')?.dispatch('click')
  check(menuRoot(document) !== undefined && events.length === 0, 'select: a disabled item neither closes nor runs')

  document.dispatch('pointerdown', { target: document.body })
  check(menuRoot(document) === undefined, 'dismiss: an outside pointer closes the menu')
  check(events.join(',') === 'closed', 'dismiss: closing reports focus return')

  events.length = 0
  menu.open({ x: 10, y: 10, editable: true, selectionText: '', flags: { canPaste: true } })
  document.dispatch('pointerdown', { target: menuRoot(document) })
  check(menuRoot(document) !== undefined, 'dismiss: a pointer inside the menu keeps it open')
  document.dispatch('keydown', { key: 'Escape' })
  check(menuRoot(document) === undefined, 'dismiss: Escape closes the menu')
  check(events.join(',') === 'closed', 'dismiss: Escape returns focus')

  menu.open({ x: 10, y: 10, editable: true, selectionText: '', flags: { canPaste: true } })
  document.dispatch('dispatching', {})
  check(menuRoot(document) !== undefined, 'dismiss: unrelated document events keep the menu open')

  menu.dispose()
  check(menuRoot(document) === undefined, 'dispose: the menu DOM is removed')
  check(events.join(',') === 'closed', 'dispose: no further focus return runs')
  check(document.listenerCount() === 0, 'dispose: document listeners are removed')
  check(menu.open({ x: 10, y: 10, editable: false, selectionText: 'x' }) === false, 'dispose: later opens report no menu')
  check(menuRoot(document) === undefined, 'dispose: later opens create no DOM')
}

/** A malformed point from the guest event falls back to the viewport margin. */
function malformedPoint(): void {
  const { document } = installFakeDom()
  const menu = createTextContextMenu({ perform: (): void => {} })
  menu.open({ x: Number.NaN, y: Number.POSITIVE_INFINITY, editable: false, selectionText: 'x' })
  const root = menuRoot(document)
  check(root?.style.left === '4px' && root?.style.top === '4px', 'point: a non-finite point falls back to the margin')
  menu.dispose()
}

/** Keyboard roving skips separators and disabled items. */
function keyboardRoving(): void {
  const { document } = installFakeDom()
  const menu = createTextContextMenu({ perform: (): void => {} })
  const flags = { canUndo: false, canRedo: true, canCut: true, canCopy: true, canPaste: false, canSelectAll: true }
  menu.open({ x: 10, y: 10, editable: true, selectionText: '', flags })
  const root = menuRoot(document)
  check(item(root, '重做')?.focused === true, 'keys: Home focus starts at the first enabled item')
  document.dispatch('keydown', { key: 'ArrowDown' })
  check(item(root, '剪切')?.focused === true, 'keys: ArrowDown skips separators and disabled items')
  document.dispatch('keydown', { key: 'ArrowDown' })
  check(item(root, '复制')?.focused === true, 'keys: ArrowDown passes over disabled paste')
  document.dispatch('keydown', { key: 'End' })
  check(item(root, '全选')?.focused === true, 'keys: End focuses the last enabled item')
  document.dispatch('keydown', { key: 'ArrowUp' })
  check(item(root, '复制')?.focused === true, 'keys: ArrowUp wraps backwards over disabled paste')
  menu.dispose()
}

/** A click with no item does not create or leave a menu behind. */
function emptyOpen(): void {
  const { document } = installFakeDom()
  const menu = createTextContextMenu({ perform: (): void => {} })
  check(menu.open({ x: 10, y: 10, editable: false, selectionText: '' }) === false, 'empty: the click reports no menu')
  check(menuRoot(document) === undefined, 'empty: no menu DOM is created')
  menu.dispose()
}

entries()
menuLifecycle()
malformedPoint()
keyboardRoving()
emptyOpen()

if (failures > 0) {
  console.error(`text-menu: ${failures} assertion(s) failed`)
  process.exitCode = 1
} else {
  console.log('text-menu: all assertions passed')
}
