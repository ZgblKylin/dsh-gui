/**
 * The popup menu surface shared by the tab strip and remote-guest context menus.
 *
 * One fixed-position menu is appended to the application document, so it is not
 * clipped by the caption band or the remote-view layer. Its position comes from
 * an anchor element (the tab strip's `⋯` trigger, below which the menu hangs) or
 * from a viewport point (a guest context menu, opened down-right of the click
 * and clamped into the window).
 *
 * The module owns the popup only: item rendering, keyboard roving, and every
 * dismissal path. Actions are reported through the `select` callback supplied
 * with each open, so callers keep ownership of the state behind the menu.
 */

/** A selectable menu item. */
export interface PopupMenuAction {
  /** Value passed to the opening's `select` callback. */
  readonly id: string
  /** Visible and accessible label. */
  readonly label: string
  /** Decorative leading glyph; the accessible name stays {@link label}. */
  readonly icon?: string
  /** Hover description; kept out of the visible item text. */
  readonly title?: string
  /** A disabled item is rendered but never activates. */
  readonly disabled?: boolean
}

/** A non-interactive separator between groups. */
export interface PopupMenuSeparator {
  readonly separator: true
}

/** One rendered entry, in order. */
export type PopupMenuEntry = PopupMenuAction | PopupMenuSeparator

/** A viewport point to open the menu at. */
export interface PopupMenuPoint {
  readonly x: number
  readonly y: number
}

/** One opening of the menu. */
export interface PopupMenuOpenOptions {
  /** Accessible name of the menu. */
  readonly label: string
  readonly entries: readonly PopupMenuEntry[]
  /** Trigger the menu hangs from; ignored when {@link point} is set. */
  readonly anchor?: HTMLElement
  /** Viewport point the menu opens at; takes precedence over {@link anchor}. */
  readonly point?: PopupMenuPoint
  /** Called with the activated item; the menu closes before this runs. */
  select(id: string): void
}

/** Which close path ran. */
export type PopupMenuCloseReason = 'select' | 'dismiss' | 'dispose'

/** What the caller may observe while the menu lives. */
export interface PopupMenuOptions {
  /** Called after the open menu closed, however it closed. */
  closed?(reason: PopupMenuCloseReason): void
  /** Attribute marking the menu root (styles and tests). */
  readonly marker: string
  /** Attribute marking an item's label span; the label is plain text when omitted. */
  readonly labelAttr?: string
  /** Attribute marking an item's decorative glyph span. */
  readonly iconAttr?: string
}

/** The menu controller. */
export interface PopupMenu {
  /** The open menu root, or undefined while closed. */
  readonly element: HTMLElement | undefined
  /** Show one menu, closing any previous one first. */
  open(options: PopupMenuOpenOptions): void
  /** Close the menu; a no-op while closed. */
  close(): void
  /** Close the menu and ignore later opens. */
  dispose(): void
}

/** Distance between an anchor and the menu. */
const GAP = 4

/** Keeps the menu inside the viewport. */
const VIEWPORT_MARGIN = 4

/** @returns whether `entry` is a selectable item. */
function isAction(entry: PopupMenuEntry): entry is PopupMenuAction {
  return (entry as PopupMenuSeparator).separator !== true
}

/**
 * Create one reusable popup menu.
 * @param options - close notification and the attributes this menu marks itself with.
 * @returns the menu controller.
 */
export function createPopupMenu(options: PopupMenuOptions): PopupMenu {
  /** The open menu root; the only trigger for DOM and listeners. */
  let root: HTMLElement | undefined
  /** The trigger the menu hangs from while open. */
  let anchor: HTMLElement | undefined
  /** The activation callback of the current opening. */
  let select: ((id: string) => void) | undefined
  /** Rendered items, in order, while open. */
  let items: HTMLButtonElement[] = []
  /** Index into the enabled items that keyboard roving is on. */
  let focused = 0
  /** Set by dispose: no DOM is created and no callback fires afterwards. */
  let disposed = false
  /** Guards the close callback against a focus change that re-enters close. */
  let closing = false

  /** @returns whether `target` is inside the open menu. */
  const isInsideMenu = (target: EventTarget | null): boolean => {
    if (root === undefined || target === null) return false
    return typeof root.contains === 'function' && root.contains(target as Node)
  }

  /** The items that can take focus. */
  const enabled = (): HTMLButtonElement[] => items.filter((item) => !item.disabled)

  /** Focus one enabled item by its index among enabled items. */
  const focusEnabled = (index: number): void => {
    const list = enabled()
    if (list.length === 0) return
    const normalized = ((index % list.length) + list.length) % list.length
    focused = normalized
    list[normalized]?.focus()
  }

  /** Move the keyboard focus within the enabled items. */
  const move = (direction: 'first' | 'last' | 'next' | 'previous'): void => {
    const list = enabled()
    if (list.length === 0) return
    if (direction === 'first') focusEnabled(0)
    else if (direction === 'last') focusEnabled(list.length - 1)
    else if (direction === 'next') focusEnabled(focused + 1)
    else focusEnabled(focused - 1)
  }

  /** @returns whether `target` is the anchor or inside it. */
  const isInsideAnchor = (target: EventTarget | null): boolean => {
    if (anchor === undefined || target === null) return false
    return typeof anchor.contains === 'function' && anchor.contains(target as Node)
  }

  /** A pointer outside the menu and its anchor dismisses it. */
  const onPointerDown = (event: Event): void => {
    if (isInsideMenu(event.target) || isInsideAnchor(event.target)) return
    close('dismiss')
  }

  /** Escape dismisses the menu and returns focus to its anchor, when it has one. */
  const onKeyDown = (event: Event): void => {
    const key = (event as { key?: unknown }).key
    if (key === 'Escape') {
      ;(event as { preventDefault?: () => void }).preventDefault?.()
      const trigger = anchor
      close('dismiss')
      trigger?.focus()
      return
    }
    if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return
    ;(event as { preventDefault?: () => void }).preventDefault?.()
    move(key === 'ArrowDown' ? 'next' : key === 'ArrowUp' ? 'previous' : key === 'Home' ? 'first' : 'last')
  }

  /** Window blur, resize, and scroll move the menu's anchor; dismissing is safer. */
  const onWindowChange = (): void => { close('dismiss') }

  /**
   * Remove the menu DOM and listeners.
   * @param reason - reported to `options.closed`.
   */
  function close(reason: PopupMenuCloseReason): void {
    if (root === undefined || closing) return
    closing = true
    try {
      const menu = root
      const done = options.closed
      root = undefined
      anchor = undefined
      select = undefined
      items = []
      focused = 0
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', onWindowChange)
      window.removeEventListener('resize', onWindowChange)
      window.removeEventListener('scroll', onWindowChange, true)
      menu.remove()
      done?.(reason)
    } finally {
      closing = false
    }
  }

  /** Clamp each axis so the menu stays fully inside the viewport. */
  function clamp(position: number, size: number, viewport: number): number {
    const limit = Math.max(VIEWPORT_MARGIN, viewport - size - VIEWPORT_MARGIN)
    const point = Number.isFinite(position) ? Math.round(position) : VIEWPORT_MARGIN
    return Math.min(Math.max(VIEWPORT_MARGIN, point), limit)
  }

  /** Place the appended menu below its anchor, or at a viewport point. */
  function place(menu: HTMLElement, openOptions: PopupMenuOpenOptions): void {
    const menuRect = menu.getBoundingClientRect()
    const width = menuRect.width || menu.offsetWidth || 0
    const height = menuRect.height || menu.offsetHeight || 0
    const viewportWidth = window.innerWidth
    const viewportHeight = window.innerHeight
    const point = openOptions.point
    if (point !== undefined) {
      menu.style.left = `${clamp(point.x, width, viewportWidth)}px`
      menu.style.top = `${clamp(point.y, height, viewportHeight)}px`
      return
    }
    const trigger = openOptions.anchor
    if (trigger === undefined) {
      menu.style.left = `${VIEWPORT_MARGIN}px`
      menu.style.top = `${VIEWPORT_MARGIN}px`
      return
    }
    const rect = trigger.getBoundingClientRect()
    const left = clamp(rect.left, width, viewportWidth)
    let top = Math.round(rect.bottom + GAP)
    if (top + height > viewportHeight - VIEWPORT_MARGIN) {
      const above = Math.round(rect.top - height - GAP)
      top = above >= VIEWPORT_MARGIN ? above : Math.max(VIEWPORT_MARGIN, viewportHeight - height - VIEWPORT_MARGIN)
    }
    menu.style.left = `${left}px`
    menu.style.top = `${top}px`
  }

  return {
    get element(): HTMLElement | undefined {
      return root
    },
    open(openOptions: PopupMenuOpenOptions): void {
      if (disposed) return
      close('dismiss')
      const menu = document.createElement('div')
      menu.setAttribute('role', 'menu')
      menu.setAttribute(options.marker, '')
      menu.setAttribute('aria-label', openOptions.label)
      menu.tabIndex = -1
      const rendered: HTMLButtonElement[] = []
      for (const entry of openOptions.entries) {
        if (!isAction(entry)) {
          const separator = document.createElement('div')
          separator.setAttribute('role', 'separator')
          menu.append(separator)
          continue
        }
        const button = document.createElement('button')
        button.type = 'button'
        button.setAttribute('role', 'menuitem')
        button.setAttribute('aria-label', entry.label)
        if (entry.icon !== undefined) {
          const icon = document.createElement('span')
          if (options.iconAttr !== undefined) icon.setAttribute(options.iconAttr, '')
          // The glyph duplicates the label's meaning; screen readers keep the
          // plain accessible name set on the button above.
          icon.setAttribute('aria-hidden', 'true')
          icon.textContent = entry.icon
          button.append(icon)
        }
        if (options.labelAttr !== undefined) {
          const label = document.createElement('span')
          label.setAttribute(options.labelAttr, '')
          label.textContent = entry.label
          button.append(label)
        } else {
          button.textContent = entry.label
        }
        if (entry.title !== undefined) button.title = entry.title
        button.disabled = entry.disabled === true
        const id = entry.id
        button.addEventListener('click', () => {
          if (button.disabled || root !== menu) return
          const run = select
          close('select')
          run?.(id)
        })
        menu.append(button)
        rendered.push(button)
      }
      document.body.append(menu)
      root = menu
      anchor = openOptions.anchor
      select = openOptions.select
      items = rendered
      focused = 0
      const trigger = openOptions.anchor
      if (trigger !== undefined) {
        trigger.setAttribute('aria-haspopup', 'menu')
        trigger.setAttribute('aria-expanded', 'true')
      }
      place(menu, openOptions)
      document.addEventListener('pointerdown', onPointerDown, true)
      document.addEventListener('keydown', onKeyDown, true)
      window.addEventListener('blur', onWindowChange)
      window.addEventListener('resize', onWindowChange)
      window.addEventListener('scroll', onWindowChange, true)
      if (items.some((item) => !item.disabled)) focusEnabled(0)
      else menu.focus()
    },
    close(): void {
      close('dismiss')
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      close('dispose')
    },
  }
}
