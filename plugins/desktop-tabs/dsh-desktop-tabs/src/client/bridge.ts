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

/** One relayed native-view notification, in the shape `playRemoteNotification` accepts. */
export interface TabViewNotifyPayload {
  readonly kind: 'notify'
  readonly title: string
  readonly body?: string
  readonly icon?: string
  readonly tag?: string
  readonly requireInteraction?: boolean
  readonly silent?: boolean
  readonly data?: unknown
}

/** A notification relayed from one native tab view. */
export interface TabViewNotifyEvent {
  readonly tabId: string
  readonly payload: TabViewNotifyPayload
}

/** The context-menu fields the image menu reads from a native tab view. */
export interface TabViewContextMenuParams {
  /** Click point relative to the view viewport, in view CSS pixels. */
  readonly x: number
  /** Click point relative to the view viewport, in view CSS pixels. */
  readonly y: number
  /** Electron's media classification; only `'image'` is reported. */
  readonly mediaType?: string
  /** The image source Electron reported for the clicked point. */
  readonly srcURL?: string
}

/** An image context-menu request relayed from one native tab view. */
export interface TabViewContextMenuEvent {
  readonly tabId: string
  readonly params: TabViewContextMenuParams
  /** Click point in this document's viewport CSS pixels, for placing the menu. */
  readonly x: number
  readonly y: number
}

/** Main-process tab view operations published by the desktop shell. */
export interface DesktopTabViewsBridge {
  /**
   * Create a persistent view for one tab and load its address.
   * @param request - tab id, absolute http/https URL, and the notification and
   *   clipboard shims to inject into the view at every ready document.
   */
  create(request: {
    readonly tabId: string
    readonly url: string
    readonly notifyShim?: string
    readonly clipboardShim?: string
  }): Promise<TabViewCreateResult>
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
  /** Hand keyboard focus back to one attached tab view. */
  focus(tabId: string): Promise<void>
  /**
   * Evaluate `code` in one tab view's main world.
   *
   * The native-view counterpart of `<webview>.executeJavaScript`; the image menu
   * uses it to run the existing capture script inside the view.
   * @param tabId - view to evaluate in.
   * @param code - self-contained script.
   * @returns the script's completion value.
   */
  execute(tabId: string, code: string): Promise<unknown>
  /**
   * Subscribe to page-title reports from the main process.
   * @param listener - called with each tab's reported title.
   * @returns a disposer that stops the subscription.
   */
  onTitle(listener: (event: TabViewTitleEvent) => void): () => void
  /**
   * Subscribe to notifications relayed from native tab views.
   * @param listener - called with each relayed payload.
   * @returns a disposer that stops the subscription.
   */
  onNotify(listener: (event: TabViewNotifyEvent) => void): () => void
  /**
   * Subscribe to image context-menu requests from native tab views.
   * @param listener - called with each request.
   * @returns a disposer that stops the subscription.
   */
  onContextMenu(listener: (event: TabViewContextMenuEvent) => void): () => void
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

/** Tab id the capability probe uses; no view can own this id. */
const PROBE_TAB_ID = '__dsh-tab-view-probe__'

/**
 * Whether the main process answers the tab view channels.
 *
 * The preload publishes `tabViews` whenever the build carries the bridge, but the
 * `dsh-tabs:*` handlers exist only when the main process imported
 * `desktop/tabs-view/main.mjs` (the launcher names it through
 * `DSH_TABS_VIEW_MODULE`). A `setBounds` for an unknown tab id is a no-op in the
 * handler and rejects with `No handler registered` when the handler is absent;
 * that difference decides which remote-view layer the strip mounts.
 * @param api - the published bridge, if any.
 * @returns whether the native layer can serve view requests.
 */
export async function tabViewsAnswering(api: DesktopTabViewsBridge | undefined = desktopTabViews()): Promise<boolean> {
  if (api === undefined) return false
  try {
    await api.setBounds({ tabId: PROBE_TAB_ID, bounds: { x: 0, y: 0, width: 0, height: 0 } })
    return true
  } catch {
    return false
  }
}
