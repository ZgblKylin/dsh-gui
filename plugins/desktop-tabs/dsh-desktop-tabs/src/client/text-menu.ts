/**
 * The remote-guest text context menu: the editing commands Electron shows for
 * the primary window's selections, rebuilt for a `<webview>` guest.
 *
 * The desktop main process attaches a `context-menu` handler to its main window
 * only. That handler turns an editable target into undo/redo/cut/copy/paste/
 * select-all and a plain selection into copy. A guest has no such handler; this
 * module rebuilds the same menu from the guest's `context-menu` parameters
 * (`isEditable`, `selectionText`, `editFlags`) and runs each command through the
 * guest's own editing methods, so xterm's selected text, the conversation
 * selection, and an editable field all behave as they do locally.
 *
 * The menu is positioned at the click point by the view layer and shares its
 * surface with the tab action menu (`popup-menu.ts`).
 */

import { createPopupMenu, type PopupMenuEntry } from './popup-menu.ts'

/** Marks the open menu root (styles.ts and tests). */
export const TEXT_MENU_ATTR = 'data-dsh-desktop-tabs-text-menu'

/** One editing command the guest can execute. */
export type TextMenuAction = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll'

/** The subset of Electron's `editFlags` this menu reads. */
export interface TextMenuEditFlags {
  readonly canUndo?: boolean
  readonly canRedo?: boolean
  readonly canCut?: boolean
  readonly canCopy?: boolean
  readonly canPaste?: boolean
  readonly canSelectAll?: boolean
}

/** What the guest's `context-menu` event reported about one click. */
export interface TextMenuOpenOptions {
  /** Viewport x of the menu's top-left corner (translated by the caller). */
  readonly x: number
  /** Viewport y of the menu's top-left corner (translated by the caller). */
  readonly y: number
  /** Whether the context is editable, as Electron reported it. */
  readonly editable: boolean
  /** Selected text, as Electron reported it. */
  readonly selectionText: string
  /** The renderer's editing capabilities; an absent flag disables its editable command. */
  readonly flags?: TextMenuEditFlags
}

/** What the menu needs from its host. */
export interface TextMenuOptions {
  /** Run one editing command in the guest the menu was opened for. */
  perform(action: TextMenuAction): void
  /** Called after an open menu closes, to hand focus back to its guest. */
  onClosed?(): void
}

/** The application-document text context menu. */
export interface TextContextMenu {
  /** The open menu root, or undefined while closed. */
  readonly element: HTMLElement | undefined
  /**
   * Show the menu at a guest click; any previous menu closes first.
   * @returns whether the click produced at least one item.
   */
  open(options: TextMenuOpenOptions): boolean
  /** Close the menu and hand focus back; a no-op while closed. */
  close(): void
  /** Close the menu without handing focus back, then refuse later opens. */
  dispose(): void
}

/** Visible labels, matching the desktop shell's native roles. */
const LABELS: Record<TextMenuAction, string> = {
  undo: '撤销',
  redo: '重做',
  cut: '剪切',
  copy: '复制',
  paste: '粘贴',
  selectAll: '全选',
}

/** Accessible name of the menu. */
const MENU_LABEL = '文本操作'

/**
 * Build the entries for one click.
 *
 * An editable target gets the edit menu; a plain selection gets copy only;
 * anything else gets no menu, matching the main window's handler.
 * @param options - the guest's context-menu report.
 * @returns entries in display order, empty when the click has no action.
 */
export function textMenuEntries(options: TextMenuOpenOptions): PopupMenuEntry[] {
  const flags = options.flags
  if (options.editable) {
    return [
      { id: 'undo', label: LABELS.undo, disabled: flags?.canUndo !== true },
      { id: 'redo', label: LABELS.redo, disabled: flags?.canRedo !== true },
      { separator: true },
      { id: 'cut', label: LABELS.cut, disabled: flags?.canCut !== true },
      { id: 'copy', label: LABELS.copy, disabled: flags?.canCopy !== true },
      { id: 'paste', label: LABELS.paste, disabled: flags?.canPaste !== true },
      { separator: true },
      { id: 'selectAll', label: LABELS.selectAll, disabled: flags?.canSelectAll !== true },
    ]
  }
  if (options.selectionText.length === 0) return []
  const canCopy = flags?.canCopy ?? true
  return [{ id: 'copy', label: LABELS.copy, disabled: !canCopy }]
}

/**
 * Create the text context menu.
 *
 * Nothing touches the document here: the menu DOM is created by `open`, so a
 * guest that never receives a text right-click creates no menu.
 * @param options - command executor and close callback.
 * @returns the menu controller.
 */
export function createTextContextMenu(options: TextMenuOptions): TextContextMenu {
  let disposed = false
  const menu = createPopupMenu({
    marker: TEXT_MENU_ATTR,
    closed: (reason): void => {
      // Disposal tears the view's layer down; there is no guest to focus.
      if (reason !== 'dispose') options.onClosed?.()
    },
  })

  return {
    get element(): HTMLElement | undefined {
      return menu.element
    },
    open(openOptions: TextMenuOpenOptions): boolean {
      if (disposed) return false
      const entries = textMenuEntries(openOptions)
      if (entries.length === 0) return false
      menu.open({
        label: MENU_LABEL,
        point: { x: openOptions.x, y: openOptions.y },
        entries,
        select: (id): void => { options.perform(id as TextMenuAction) },
      })
      return true
    },
    close(): void {
      menu.close()
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      menu.dispose()
    },
  }
}
