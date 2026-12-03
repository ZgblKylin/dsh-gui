/**
 * The desktop shell's bridges, as the browser half consumes them.
 *
 * The shell exposes `window.dshDesktop` in the application document
 * (protocol version 1). `browser.acquire(workspace)` reserves one guest and
 * returns its single-use lease plus the process-local partition approved for it;
 * a `<webview>` whose `src` is `about:blank#<lease>` and whose `partition` is
 * that value is the only shape the shell attaches. The type is declared here
 * rather than imported from the sidebar-browser package: the shell's contract is
 * the object it publishes, and this plugin requests no other package's code.
 *
 * `tabViews` is the main-process `WebContentsView` layer: the shell creates and
 * positions the views, and the browser half only supplies each tab's address,
 * bounds, and visibility. It is absent in every shell without that layer.
 */

/** One approved guest reservation. */
export interface DesktopBrowserReservation {
  /** Single-use identity of this reservation. */
  readonly lease: string
  /** Storage partition approved for this reservation. */
  readonly partition: string
}

/** Lease-scoped guest operations published by the desktop shell. */
export interface DesktopBrowserBridge {
  /**
   * Reserve one guest in the storage account named by `workspace`; the same
   * account keeps the same partition for the process lifetime.
   * @param workspace - opaque storage-account identity, 1..4096 characters.
   * @returns the approved reservation.
   */
  acquire(workspace: string): Promise<DesktopBrowserReservation>
  /**
   * Destroy a reservation's guest and release its lease.
   * @param lease - the caller's lease.
   */
  release(lease: string): Promise<void>
}

/** A view's placement in page CSS pixels. */
export interface TabViewBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Result of asking the shell to create one tab view. */
export interface TabViewCreateResult {
  readonly ok: boolean
  /** Why creation failed; present when `ok` is false. */
  readonly error?: string
}

/** A page-title report from one native tab view. */
export interface TabViewTitleEvent {
  readonly tabId: string
  readonly title: string
}

/** Main-process tab view operations published by the desktop shell. */
export interface DesktopTabViewsBridge {
  /**
   * Create a persistent view for one tab and load its address.
   * @param request - tab id and absolute http/https URL.
   */
  create(request: { readonly tabId: string; readonly url: string }): Promise<TabViewCreateResult>
  /**
   * Move a tab's view; bounds are page CSS pixels, converted by the shell.
   * @param request - tab id and its surface rectangle.
   */
  setBounds(request: { readonly tabId: string; readonly bounds: TabViewBounds }): Promise<void>
  /** Attach one tab's view to the window, above the page. */
  show(tabId: string): Promise<void>
  /** Detach one tab's view while keeping it alive. */
  hide(tabId: string): Promise<void>
  /** Destroy one tab's view and flush its partition storage. */
  destroy(tabId: string): Promise<void>
  /**
   * Subscribe to page-title reports from the main process.
   * @param listener - called with each tab's reported title.
   * @returns a disposer that stops the subscription.
   */
  onTitle(listener: (event: TabViewTitleEvent) => void): () => void
}

/**
 * Read the carrier published by the desktop shell.
 * @returns the guest bridge, or undefined outside the desktop application.
 */
export function desktopBrowser(): DesktopBrowserBridge | undefined {
  const carrier = (globalThis as typeof globalThis & {
    dshDesktop?: { readonly protocolVersion?: number; readonly browser?: DesktopBrowserBridge }
  }).dshDesktop
  if (carrier?.protocolVersion !== 1) return undefined
  return carrier.browser
}

/**
 * Read the native tab-view bridge published by the desktop shell.
 * @returns the tab view bridge, or undefined outside the desktop application or
 * without the main-process tab view layer.
 */
export function desktopTabViews(): DesktopTabViewsBridge | undefined {
  const carrier = (globalThis as typeof globalThis & {
    dshDesktop?: { readonly protocolVersion?: number; readonly tabViews?: DesktopTabViewsBridge }
  }).dshDesktop
  if (carrier?.protocolVersion !== 1) return undefined
  return carrier.tabViews
}
