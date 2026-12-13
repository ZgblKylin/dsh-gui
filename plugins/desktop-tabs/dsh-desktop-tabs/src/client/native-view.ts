/**
 * The main-process tab view layer: one retained `WebContentsView` per remote tab,
 * created and positioned by the desktop shell's main process and driven over
 * `window.dshDesktop.tabViews` (see `desktop/tabs-view/main.mjs`).
 *
 * Each tab id owns the persistent partition `persist:dsh-tabs-<sha256(tabId)>`,
 * so its storage survives a restart without the snapshot layer
 * (`./guest-storage.ts`), which only serves the leased `<webview>` path.
 * {@link RemoteTarget.account} does not participate: the partition key is the tab
 * id, derived by the shell.
 *
 * The layer element is a placeholder: the native view floats above the page in
 * window content coordinates. The layer reports each shown surface's CSS-pixel
 * `getBoundingClientRect()` and the main process converts it with the page zoom
 * factor. Only the active tab's view is attached; the others stay alive but
 * detached, so switching preserves document state, scroll position, connections,
 * and in-page work.
 *
 * The relays bound to the `<webview>` element API are provided here through the
 * main-process view module's IPC channels: the notification shim runs inside the
 * view and its payloads arrive over `dsh-tabs:notify`, image context menus arrive
 * over `dsh-tabs:context-menu` and are drawn by the same application-document
 * menu (`./image-menu.ts`), and the clipboard write fallback (`./clipboard-relay.ts`)
 * is injected by the main process into every ready document alongside the
 * origin-scoped permissions the view session grants. Desktop shortcut input is
 * attached by the shell's `keyboard` module to each view's `webContents` (see
 * `main.mjs`).
 *
 * A native child view is composited above the application document, so the
 * application-document image menu would stay behind it. The layer detaches the
 * covered view while the menu is open and reattaches it once the menu closes.
 * The same applies to every application-document overlay that drops into the
 * content area (the tab action menu, the `+` panel, the connection settings
 * panel): the shell suspends the layer while one is open (`suspend`/`resume`)
 * and the layer only reattaches the active tab afterwards.
 */
import type {
  DesktopTabViewsBridge,
  TabViewBounds,
  TabViewContextMenuEvent,
  TabViewNotifyEvent,
} from './bridge.ts'
import { CLIPBOARD_SHIM_SOURCE } from './clipboard-relay.ts'
import { copyImageToClipboard, createImageContextMenu, readGuestImage } from './image-menu.ts'
import { NOTIFY_SHIM_SOURCE, playRemoteNotification } from './notify-relay.ts'
import {
  COVER_ATTR,
  LOG_ATTR,
  STATUS_ATTR,
  SURFACE_ATTR,
  VIEW_ATTR,
  type RemoteTarget,
  type RemoteView,
} from './view-contract.ts'
import { createWindowTitle, type WindowTitle } from './window-title.ts'

/** One tab's part of the layer: its placeholder, title, and native view state. */
interface Surface {
  /** Tab id this surface belongs to. */
  readonly id: string
  /** The surface element; its rectangle is the native view's bounds. */
  readonly root: HTMLElement
  readonly status: HTMLElement
  readonly log: HTMLElement
  /** Target URL of the view the main process holds; absent without a view. */
  url?: string
  /** Whether the main process holds a live view for this surface. */
  created: boolean
  /** Whether the main process currently has the view attached to the window. */
  shown: boolean
  /** The last bounds reported for this surface, in page CSS pixels. */
  bounds?: TabViewBounds
  /** Page title last reported by the view; cleared with the view. */
  title?: string
  /** Invalidates async transitions of a replaced or unloaded view. */
  generation: number
}

/**
 * Create the main-process tab view layer.
 * @param bridge - tab view operations from the desktop shell's main process.
 * @returns the layer and its transitions.
 */
export function createNativeRemoteView(bridge: DesktopTabViewsBridge): RemoteView {
  const element = document.createElement('div')
  element.setAttribute(VIEW_ATTR, '')
  element.hidden = true
  /** One surface per remote tab that has been activated in this mount. */
  const surfaces = new Map<string, Surface>()
  /** The tab whose surface is currently visible; undefined reveals the native UI. */
  let activeId: string | undefined
  /** Set by `dispose()`; every async continuation stops when it is true. */
  let disposed = false
  /** The window-title layer: takes the document title over for the active page. */
  const windowTitle: WindowTitle = createWindowTitle()
  /** The tab whose view the open image menu covers; undefined while no menu hides one. */
  let menuHiddenId: string | undefined
  /**
   * Set while an application-document overlay covers the content area. The layer
   * keeps the active view detached until `resume`; repeated calls are a state
   * marker, not another hide.
   */
  let suspended = false

  /** Follow the layer's layout so the native view tracks the placeholder. */
  const observer = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => { syncActiveBounds() })
    : undefined
  /**
   * The application-document image menu. The view session grants clipboard
   * read/write only to the view's own origin, but the menu still belongs to this
   * document: it keeps one menu implementation for both view layers, and its
   * copy path writes through this document's clipboard surface.
   */
  const imageMenu = createImageContextMenu({
    write: copyImageToClipboard,
    onClosed: (): void => {
      menuHiddenId = undefined
      // Hand focus back to the tab the layer is showing now (the menu's own tab
      // may have been switched away from while it was open). An overlay that
      // opened meanwhile keeps the layer suspended; its own `resume` restores.
      restoreActive()
    },
  })

  const setCover = (covered: boolean): void => {
    if (covered) document.documentElement.setAttribute(COVER_ATTR, '')
    else document.documentElement.removeAttribute(COVER_ATTR)
  }

  const setStatus = (surface: Surface, text: string | undefined): void => {
    surface.status.textContent = text === undefined ? '' : redact(text)
    surface.status.hidden = text === undefined
  }

  const setLog = (surface: Surface, lines: readonly string[]): void => {
    surface.log.textContent = lines.map(redact).join('\n')
    surface.log.hidden = lines.length === 0
    surface.log.scrollTop = surface.log.scrollHeight
  }

  /** Report the active surface's rectangle; only a live, attached, visible view moves. */
  const reportBounds = (surface: Surface): void => {
    if (disposed || surface.id !== activeId || !surface.created || !surface.shown) return
    if (element.hidden || surface.root.hidden) return
    const rect = surface.root.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const bounds: TabViewBounds = {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    }
    const previous = surface.bounds
    if (
      previous !== undefined
      && previous.x === bounds.x
      && previous.y === bounds.y
      && previous.width === bounds.width
      && previous.height === bounds.height
    ) {
      return
    }
    surface.bounds = bounds
    void bridge.setBounds({ tabId: surface.id, bounds }).catch((error: unknown) => {
      console.warn('[dsh-desktop-tabs] native tab view bounds failed:', error)
      // A failed report is retried by the next layout event.
      if (surface.bounds === bounds) surface.bounds = undefined
    })
  }

  /** Report the active surface's rectangle, when it has one. */
  const syncActiveBounds = (): void => {
    if (activeId === undefined) return
    const surface = surfaces.get(activeId)
    if (surface !== undefined) reportBounds(surface)
  }

  /** Attach one tab's view and move it onto the placeholder. */
  const reveal = (surface: Surface): void => {
    if (disposed) return
    // Never attach a view whose placeholder is hidden or that an open overlay,
    // the image menu, or the shell's own hidden state would cover.
    if (suspended || menuHiddenId === surface.id || element.hidden || surface.root.hidden) {
      if (surface.shown) conceal(surface)
      return
    }
    surface.shown = true
    void bridge.show(surface.id).catch((error: unknown) => {
      surface.shown = false
      console.warn('[dsh-desktop-tabs] native tab view show failed:', error)
    })
    reportBounds(surface)
  }

  /**
   * Show and focus the active tab's view once nothing covers it: neither an
   * application-document overlay (`suspend`) nor the image menu.
   */
  const restoreActive = (): void => {
    if (disposed || suspended || menuHiddenId !== undefined) return
    const id = activeId
    if (id === undefined) return
    const surface = surfaces.get(id)
    if (surface === undefined || !surface.created) return
    reveal(surface)
    void bridge.focus(id).catch((error: unknown) => {
      console.warn('[dsh-desktop-tabs] native tab view focus failed:', error)
    })
  }

  /** Detach one tab's view while keeping its document alive. */
  const conceal = (surface: Surface): void => {
    // `shown` tracks the last successful attach: a created view that is not
    // shown is already detached, so a second hide would only add IPC noise.
    if (!surface.shown) return
    surface.shown = false
    void bridge.hide(surface.id).catch((error: unknown) => {
      console.warn('[dsh-desktop-tabs] native tab view hide failed:', error)
    })
  }

  /** Destroy one tab's native view; the surface keeps its placeholder. */
  const destroyView = (surface: Surface): void => {
    surface.created = false
    surface.shown = false
    surface.url = undefined
    surface.title = undefined
    surface.bounds = undefined
    void bridge.destroy(surface.id).catch((error: unknown) => {
      console.warn('[dsh-desktop-tabs] native tab view destroy failed:', error)
    })
  }

  /** Apply the active surface's page title, or restore the native title. */
  const applyTitle = (): void => {
    const title = activeId === undefined ? undefined : surfaces.get(activeId)?.title
    if (title === undefined || title.trim() === '') windowTitle.showNative()
    else windowTitle.showRemote(title)
  }

  /**
   * Reveal one tab's surface (or the empty layer) and synchronize visibility.
   * @param id - tab to reveal, or undefined for the native UI.
   */
  const showActive = (id: string | undefined): void => {
    activeId = id
    // Any switch or hide dismisses an open image menu; `activeId` is already the
    // new tab, so its close callback returns focus to the view being shown.
    imageMenu.close()
    for (const [key, surface] of surfaces) surface.root.hidden = key !== id
    const surface = id === undefined ? undefined : surfaces.get(id)
    if (id === undefined) {
      for (const candidate of surfaces.values()) conceal(candidate)
      applyTitle()
      element.hidden = true
      setCover(false)
      return
    }
    for (const [key, candidate] of surfaces) if (key !== id) conceal(candidate)
    element.hidden = false
    setCover(true)
    applyTitle()
    if (suspended) {
      // The overlay keeps covering the content area; the new tab's view waits
      // for `resume` and then follows the active tab, not the overlay's tab.
      if (surface !== undefined) conceal(surface)
      return
    }
    if (surface?.created === true) reveal(surface)
  }

  /** The tab's surface, created on first use. */
  const surfaceOf = (id: string): Surface => {
    const existing = surfaces.get(id)
    if (existing !== undefined) return existing
    const root = document.createElement('div')
    root.setAttribute(SURFACE_ATTR, id)
    // A surface created while its tab is already active must be visible: the
    // layer is shown before its first view exists, and only the active
    // surface's rectangle positions the native view.
    root.hidden = id !== activeId
    const status = document.createElement('p')
    status.setAttribute(STATUS_ATTR, '')
    status.hidden = true
    const log = document.createElement('pre')
    log.setAttribute(LOG_ATTR, '')
    log.hidden = true
    root.append(status, log)
    const surface: Surface = { id, root, status, log, created: false, shown: false, generation: 0 }
    surfaces.set(id, surface)
    element.append(root)
    observer?.observe(root)
    return surface
  }

  const stopTitles = bridge.onTitle((event) => {
    if (disposed) return
    const surface = surfaces.get(event.tabId)
    if (surface === undefined) return
    surface.title = typeof event.title === 'string' ? event.title : ''
    if (event.tabId === activeId) applyTitle()
  })

  // A shell that predates these channels still publishes `tabViews`; keep the
  // layer working (without the relays) instead of failing on construction.
  const stopNotify = typeof bridge.onNotify === 'function'
    ? bridge.onNotify((event: TabViewNotifyEvent) => {
      if (disposed || !surfaces.has(event.tabId)) return
      playRemoteNotification(event.payload)
    })
    : (): void => {}

  const stopContextMenu = typeof bridge.onContextMenu === 'function'
    ? bridge.onContextMenu((event: TabViewContextMenuEvent) => {
      if (disposed) return
      const surface = surfaces.get(event.tabId)
      if (surface === undefined || !surface.created) return
      const params = event.params
      if (params === undefined || params.mediaType !== 'image') return
      const x = Number.isFinite(event.x) ? event.x : 0
      const y = Number.isFinite(event.y) ? event.y : 0
      const pointX = Number.isFinite(params.x) ? params.x : 0
      const pointY = Number.isFinite(params.y) ? params.y : 0
      const srcURL = typeof params.srcURL === 'string' ? params.srcURL : ''
      // A child view is composited above this document, so an application menu
      // placed over it would be invisible and unreachable; detach the view while
      // the menu is open. `showActive` reattaches whichever tab is active next.
      if (event.tabId === activeId) {
        menuHiddenId = event.tabId
        conceal(surface)
      }
      imageMenu.open({
        x,
        y,
        // The capture script runs inside the view; same script as the `<webview>`
        // path, reached through the main process instead of the element API.
        image: readGuestImage(
          { executeJavaScript: (code: string) => bridge.execute(event.tabId, code) },
          { x: pointX, y: pointY, srcURL },
        ),
      })
    })
    : (): void => {}

  const onWindowResize = (): void => { syncActiveBounds() }
  window.addEventListener('resize', onWindowResize)

  return {
    element,
    activate(id: string): void {
      showActive(id)
    },
    hasGuest(id: string): boolean {
      return surfaces.get(id)?.created === true
    },
    open(id: string, title: string): void {
      const surface = surfaceOf(id)
      surface.generation += 1
      conceal(surface)
      destroyView(surface)
      setStatus(surface, `正在连接 ${title}…`)
      setLog(surface, [])
      if (activeId === id) applyTitle()
    },
    fail(id: string, text: string): void {
      const surface = surfaceOf(id)
      surface.generation += 1
      conceal(surface)
      destroyView(surface)
      setStatus(surface, text)
      if (activeId === id) applyTitle()
    },
    setLog(id: string, lines: readonly string[]): void {
      setLog(surfaceOf(id), lines)
    },
    show(id: string, target: RemoteTarget): void {
      const surface = surfaceOf(id)
      surface.generation += 1
      const generation = surface.generation
      conceal(surface)
      destroyView(surface)
      setStatus(surface, `正在连接 ${target.title}…`)
      setLog(surface, [])
      void bridge.create({
        tabId: id,
        url: target.url,
        notifyShim: NOTIFY_SHIM_SOURCE,
        clipboardShim: CLIPBOARD_SHIM_SOURCE,
      })
        .then((result) => {
          if (disposed || generation !== surface.generation) {
            if (result.ok) void bridge.destroy(id).catch(() => { /* a superseded view is already gone */ })
            return
          }
          if (!result.ok) {
            setStatus(surface, `${target.title} 加载失败：${result.error ?? 'unknown error'}`)
            if (activeId === id) applyTitle()
            return
          }
          surface.created = true
          surface.url = target.url
          setStatus(surface, undefined)
          if (activeId === id) reveal(surface)
        })
        .catch((error: unknown) => {
          if (generation !== surface.generation) return
          setStatus(surface, `${target.title} 加载失败：${message(error)}`)
        })
    },
    unload(id: string): void {
      const surface = surfaces.get(id)
      if (surface === undefined) return
      surface.generation += 1
      conceal(surface)
      destroyView(surface)
      observer?.unobserve(surface.root)
      surface.root.remove()
      surfaces.delete(id)
      if (activeId === id) showActive(undefined)
    },
    removeStoredState(): void {
      // The native path keeps its state in a persistent partition, not in a
      // snapshot: there is nothing to delete here. Deleting the partition when a
      // tab is removed is separate work.
    },
    hide(): void {
      showActive(undefined)
    },
    suspend(): void {
      if (disposed || suspended) return
      suspended = true
      // The only attached view belongs to the active tab.
      const surface = activeId === undefined ? undefined : surfaces.get(activeId)
      if (surface !== undefined) conceal(surface)
    },
    resume(): void {
      if (disposed || !suspended) return
      suspended = false
      restoreActive()
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      suspended = false
      window.removeEventListener('resize', onWindowResize)
      observer?.disconnect()
      try {
        stopTitles()
      } catch (error: unknown) {
        console.warn('[dsh-desktop-tabs] native tab view title unsubscribe failed:', error)
      }
      try {
        stopNotify()
        stopContextMenu()
      } catch (error: unknown) {
        console.warn('[dsh-desktop-tabs] native tab view relay unsubscribe failed:', error)
      }
      imageMenu.dispose()
      for (const surface of surfaces.values()) {
        surface.generation += 1
        destroyView(surface)
        surface.root.remove()
      }
      surfaces.clear()
      activeId = undefined
      element.remove()
      setCover(false)
      windowTitle.showNative()
      windowTitle.dispose()
    },
  }
}

/** @returns an error's message, or its string form. */
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Strip a launch token from anything rendered.
 * @param value - one status or log line.
 * @returns the line with every `token=` value masked.
 */
function redact(value: string): string {
  return value.replace(/([?&]token=)[^\s&"']+/gi, '$1***')
}
