/**
 * The remote-view contract shared by the tab layer's two implementations.
 *
 * `./view.ts` provides the leased `<webview>` layer and selects the
 * implementation; `./native-view.ts` provides the main-process
 * `WebContentsView` layer. Both the interfaces and the DOM markers live here so
 * neither implementation imports the other, and `view.ts` re-exports the public
 * surface it always published.
 */

/** One remote destination to present. */
export interface RemoteTarget {
  /** Storage account; the same value keeps the same cookie jar across unloads. */
  readonly account: string
  /** Absolute http/https URL to load. */
  readonly url: string
  /** Tab title, used for the accessible label and status text. */
  readonly title: string
}

/** The layer's element plus its transitions. */
export interface RemoteView {
  /** The layer to append to the document. */
  readonly element: HTMLElement
  /** Reveal a tab's surface (its guest or placeholder); no surface yet shows an empty layer. */
  activate(id: string): void
  /** @returns whether the tab currently has a live guest. */
  hasGuest(id: string): boolean
  /** Show a tab's connecting placeholder, unloading its guest. */
  open(id: string, title: string): void
  /** Show a tab's failure placeholder, unloading its guest; the log stays visible. */
  fail(id: string, text: string): void
  /** @param lines - one tab's connection progress log, oldest first; scrolls to the newest line. */
  setLog(id: string, lines: readonly string[]): void
  /** Load a tab's address in a fresh guest, replacing any guest it already had. */
  show(id: string, target: RemoteTarget): void
  /** Unload one tab's guest and drop its surface (the tab is being closed or refreshed). */
  unload(id: string): void
  /** Delete one tab's saved guest storage; call only when the tab itself is deleted. */
  removeStoredState(id: string): void
  /**
   * Keep the view layer open (as the app document) while an application-document
   * overlay must be seen above it. Idempotent: the layer keeps a suspended state
   * marker until the matching `resume`, so opening a second overlay does not hide
   * twice. The `<webview>` layer draws the overlay above the guest, so it treats
   * this as a no-op.
   */
  suspend(id: string): void
  /**
   * Leave the suspended state and show the active tab's view again (with focus),
   * unless another overlay or the image menu still covers it. Safe to call
   * without a matching `suspend`.
   */
  resume(id: string): void
  /** Reveal the native UI; every tab's guest stays alive. */
  hide(): void
  /** Unload every guest and detach the layer. */
  dispose(): void
}

/** Marks the view layer. */
export const VIEW_ATTR = 'data-dsh-desktop-tabs-view'
/** Marks the `<html>` element while the layer covers the application. */
export const COVER_ATTR = 'data-dsh-desktop-tabs-cover'
/** Marks one tab's surface inside the layer. */
export const SURFACE_ATTR = 'data-dsh-desktop-tabs-surface'
/** Marks a surface's status line, shown while loading or after a failure. */
export const STATUS_ATTR = 'data-dsh-desktop-tabs-status'
/** Marks a surface's connection progress log. */
export const LOG_ATTR = 'data-dsh-desktop-tabs-log'
