/**
 * The action menu behind one tab row's `⋯` trigger.
 *
 * The tab strip owns the tab and its connection; this module adapts the shared
 * popup menu (`popup-menu.ts`) to the tab actions: the menu hangs below its
 * trigger, entries carry their action id, and the trigger's `aria-expanded`
 * follows every open and close. Actions are reported through the `select`
 * callback supplied with each open, so the strip keeps ownership of the tab
 * state and the connection lifecycle.
 */

import { createPopupMenu } from './popup-menu.ts'

/** Marks the open menu root (styles.ts and tests). */
export const TAB_MENU_ATTR = 'data-dsh-desktop-tabs-tab-menu'

/** Marks an item's leading glyph. */
export const TAB_MENU_ICON_ATTR = 'data-dsh-desktop-tabs-tab-menu-icon'

/** Marks an item's text label. */
export const TAB_MENU_LABEL_ATTR = 'data-dsh-desktop-tabs-tab-menu-label'

/** The actions one tab menu offers. */
export type TabMenuAction = 'refresh' | 'restart' | 'disconnect'

/** One rendered item. */
export interface TabMenuEntry {
  readonly action: TabMenuAction
  readonly label: string
  /** Decorative leading glyph; the accessible name stays {@link label}. */
  readonly icon?: string
  /** A disabled item is rendered but never activates. */
  readonly disabled?: boolean
  /** Hover description; kept out of the visible item text. */
  readonly title?: string
}

/** One opening of the menu. */
export interface TabMenuOpenOptions {
  /** Trigger the menu hangs from; also receives focus again on Escape. */
  readonly anchor: HTMLElement
  /** Accessible name of the menu. */
  readonly label: string
  readonly entries: readonly TabMenuEntry[]
  /** Called with the activated entry; the menu closes before this runs. */
  select(action: TabMenuAction): void
}

/** What the caller may observe while the menu lives. */
export interface TabActionMenuOptions {
  /** Called after the open menu closed, however it closed. */
  closed?(): void
}

/** The menu controller. */
export interface TabActionMenu {
  /** The open menu root, or undefined while closed. */
  readonly element: HTMLElement | undefined
  /** Show one menu, closing any previous one first. */
  open(options: TabMenuOpenOptions): void
  /** Close the menu; a no-op while closed. */
  close(): void
  /** Close the menu and ignore later opens. */
  dispose(): void
}

/**
 * Create the tab action menu.
 *
 * Nothing touches the document until the first `open`, so a strip that never
 * shows a tab never creates menu DOM.
 * @param options - close notification.
 * @returns the menu controller.
 */
export function createTabActionMenu(options: TabActionMenuOptions = {}): TabActionMenu {
  /** The trigger whose `aria-expanded` a close clears. */
  let anchor: HTMLElement | undefined
  /** Set by dispose: no attribute changes or opens afterwards. */
  let disposed = false
  const menu = createPopupMenu({
    marker: TAB_MENU_ATTR,
    iconAttr: TAB_MENU_ICON_ATTR,
    labelAttr: TAB_MENU_LABEL_ATTR,
    closed: (): void => {
      if (anchor !== undefined) anchor.setAttribute('aria-expanded', 'false')
      anchor = undefined
      options.closed?.()
    },
  })

  return {
    get element(): HTMLElement | undefined {
      return menu.element
    },
    open(openOptions: TabMenuOpenOptions): void {
      if (disposed) return
      menu.close()
      anchor = openOptions.anchor
      anchor.setAttribute('aria-haspopup', 'menu')
      anchor.setAttribute('aria-expanded', 'true')
      menu.open({
        label: openOptions.label,
        anchor: openOptions.anchor,
        entries: openOptions.entries.map((entry) => ({
          id: entry.action,
          label: entry.label,
          icon: entry.icon,
          title: entry.title,
          disabled: entry.disabled,
        })),
        select: (id): void => { openOptions.select(id as TabMenuAction) },
      })
    },
    close(): void {
      menu.close()
    },
    dispose(): void {
      disposed = true
      menu.dispose()
    },
  }
}
