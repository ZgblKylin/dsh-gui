/**
 * The remote-view layer: one retained leased `<webview>` per open remote tab.
 *
 * Every remote tab owns a surface in this layer. Showing a tab reveals its
 * surface while the guests of the other tabs stay attached and keep running,
 * hidden with their surfaces, so switching preserves document state, scroll
 * position, connections, and in-page work. A guest is unloaded only when its
 * tab is closed or refreshed, or when the layer is disposed.
 *
 * Re-acquiring a lease for the same storage account maps back to the partition
 * the shell already holds, so one unload keeps the tab's cookie jar for the
 * lifetime of the application process (the partitions are not `persist:` — they
 * do not survive a restart).
 *
 * Because those partitions do not survive a restart, this layer also carries each
 * guest's `localStorage` in the application document's own storage and writes the
 * missing keys back on the next mount (see `./guest-storage.ts`).
 *
 * Window title: the desktop window follows the main document's title, so while a
 * remote page is shown this layer takes that title over with the page's own
 * title and restores the native title for the local tab, a connecting tab, or a
 * failure (see `./window-title.ts`).
 *
 * Concurrency: each surface carries a generation number that every transition
 * replacing or unloading its guest increments. A mount still awaiting
 * `acquire()` for a superseded surface is released instead of attaching a guest
 * nobody shows.
 */

import type { DesktopBrowserBridge, DesktopBrowserReservation } from './bridge.ts'
import { installClipboardShim } from './clipboard-relay.ts'
import {
  GUEST_STORAGE_FLUSH_TIMEOUT_MS,
  GUEST_STORAGE_SAVE_INTERVAL_MS,
  removeGuestStorageSnapshot,
  restoreGuestStorage,
  saveGuestStorageSnapshot,
  type GuestStorageArea,
} from './guest-storage.ts'
import { copyImageToClipboard, createImageContextMenu, readGuestImage } from './image-menu.ts'
import { createTextContextMenu, type TextMenuAction, type TextMenuEditFlags } from './text-menu.ts'
import {
  drainRemoteNotifications,
  installNotifyShim,
  playRemoteNotification,
  REMOTE_NOTIFY_POLL_MS,
} from './notify-relay.ts'
import { createWindowTitle, type WindowTitle } from './window-title.ts'

/** The Electron tag API this layer calls. */
interface WebviewElement extends HTMLElement {
  loadURL(url: string): Promise<void>
  reload(): void
  isLoading(): boolean
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
  /** Current guest page title; the fallback when a title event carries none. */
  getTitle?(): string
  /** Editing commands Electron exposes for the guest's focused frame. */
  focus(): void
  undo?(): void
  redo?(): void
  cut?(): void
  copy?(): void
  paste?(): void
  selectAll?(): void
}

/** A main-frame navigation failure event. */
interface LoadFailureEvent extends Event {
  readonly isMainFrame: boolean
  readonly errorCode: number
  readonly errorDescription: string
}

/** A guest main-frame title update (`page-title-updated`); `title` may be empty. */
interface PageTitleEvent extends Event {
  readonly title: string
}

/** The subset of Electron's `<webview>` context-menu params this layer reads. */
interface ContextMenuParams {
  /** x of the click, relative to the guest viewport. */
  readonly x: number
  /** y of the click, relative to the guest viewport. */
  readonly y: number
  /** `'image'` for an image, `'none'`, `'text'`, `'canvas'`, … otherwise. */
  readonly mediaType?: string
  /** The image source when `mediaType` is `'image'`. */
  readonly srcURL?: string
  /** Whether the context is editable (`input`, `textarea`, `contenteditable`). */
  readonly isEditable?: boolean
  /** Selected text at the click, including xterm's hidden textarea selection. */
  readonly selectionText?: string
  /** Editing capabilities reported by the guest renderer. */
  readonly editFlags?: TextMenuEditFlags
}

/** A guest `context-menu` event (Electron delivers its params on `params`). */
interface ContextMenuEvent extends Event {
  readonly params: ContextMenuParams
}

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
const SURFACE_ATTR = 'data-dsh-desktop-tabs-surface'
/** Marks a surface's status line, shown while loading or after a failure. */
const STATUS_ATTR = 'data-dsh-desktop-tabs-status'
/** Marks a surface's connection progress log. */
const LOG_ATTR = 'data-dsh-desktop-tabs-log'

/** `ERR_ABORTED`: emitted for the superseded bootstrap navigation, not a failure. */
const ERR_ABORTED = -3

/** One tab's part of the layer: its own status, log, guest, and lease. */
interface Surface {
  /** Tab id this surface belongs to. */
  readonly id: string
  /** The surface element; hidden while another tab is shown. */
  readonly root: HTMLElement
  readonly status: HTMLElement
  readonly log: HTMLElement
  /** The tab's retained guest, absent while connecting or after a failure. */
  guest?: WebviewElement
  /** The title last reported by {@link guest}'s page; cleared with the guest. */
  title?: string
  /** Lease owned by {@link guest}. */
  lease?: string
  /** Invalidates mounts and listeners of a replaced or unloaded guest. */
  generation: number
  /** Drains this guest's relayed notifications; cleared with the guest. */
  timer?: number
  /** Writes this guest's storage; present while a ready target guest lives. */
  save?: () => Promise<void>
  /** Periodic snapshot timer; cleared with the guest. */
  storageTimer?: number
  /** Tail of this surface's flush → destroy chain, so teardowns never overlap. */
  teardown?: Promise<void>
}

/** One surface transition: the generation it owns and the teardown to wait for. */
interface SurfaceTransition {
  readonly surface: Surface
  readonly generation: number
  /** Whether the teardown finished synchronously (nothing had to be flushed). */
  readonly immediate: boolean
  /** Settles after the flush and destroy, or as soon as a newer transition supersedes it. */
  readonly settled: Promise<void>
}

/**
 * Create the remote-view layer.
 * @param bridge - guest lease operations from the desktop shell.
 * @returns the layer and its transitions.
 */
export function createRemoteView(bridge: DesktopBrowserBridge): RemoteView {
  const element = document.createElement('div')
  element.setAttribute(VIEW_ATTR, '')
  element.hidden = true
  /** One surface per remote tab that has been activated in this mount. */
  const surfaces = new Map<string, Surface>()
  /** The tab whose surface is currently visible; undefined reveals the native UI. */
  let activeId: string | undefined
  /** The window-title layer: takes the document title over for the active remote page. */
  const windowTitle: WindowTitle = createWindowTitle()
  /**
   * The application-document menu for a guest image. The guest session denies the
   * clipboard permission, so the write happens in this document (see
   * image-menu.ts); on close, focus returns to the guest the menu covered.
   */
  const imageMenu = createImageContextMenu({
    write: copyImageToClipboard,
    onClosed: (): void => {
      if (activeId !== undefined) surfaces.get(activeId)?.guest?.focus()
    },
  })
  /** The guest whose text menu is open; also the target of its edit commands. */
  let textMenuGuest: WebviewElement | undefined
  /**
   * The application-document menu for editable and selected guest content. The
   * guest has no main-process context menu, so the menu and the editing command
   * both run from this document (see text-menu.ts).
   */
  const textMenu = createTextContextMenu({
    perform: (action: TextMenuAction): void => {
      const guest = textMenuGuest
      if (guest === undefined) return
      guest.focus()
      guest[action]?.()
    },
    onClosed: (): void => {
      if (activeId !== undefined) surfaces.get(activeId)?.guest?.focus()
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
    // Keep the newest line in view; the log is the only progress feedback until
    // the guest exists.
    surface.log.scrollTop = surface.log.scrollHeight
  }

  const release = (lease: string): void => {
    void bridge.release(lease).catch((error: unknown) => {
      console.warn('[dsh-desktop-tabs] guest release failed:', error)
    })
  }

  /**
   * Mark the document while the layer covers the application, so the plugin's
   * stylesheet hides the application root (`visibility`, keeping its layout and
   * React state). Any skin or onboarding surface drawn inside that root goes
   * with it; what the root does not own is covered by the opaque layer itself.
   */
  const showActive = (id: string | undefined): void => {
    // Any switch, hide, or retransition dismisses an open image menu; setting
    // the active tab first lets its close callback return focus to the guest the
    // layer is about to show (or to nothing for the local tab).
    activeId = id
    imageMenu.close()
    textMenu.close()
    for (const [key, surface] of surfaces) surface.root.hidden = key !== id
    // The window title follows the active remote page. A tab that has not
    // reported a title yet (connecting, failed, or the local tab) shows the
    // native title instead; the guest's `page-title-updated` hands it over once
    // its document sets one.
    const title = id === undefined ? undefined : surfaces.get(id)?.title
    if (title === undefined || title.trim() === '') windowTitle.showNative()
    else windowTitle.showRemote(title)
    if (id === undefined) {
      element.hidden = true
      setCover(false)
      return
    }
    element.hidden = false
    setCover(true)
    surfaces.get(id)?.guest?.focus()
  }

  /** The tab's surface, created on first use. */
  const surfaceOf = (id: string): Surface => {
    const existing = surfaces.get(id)
    if (existing !== undefined) return existing
    const root = document.createElement('div')
    root.setAttribute(SURFACE_ATTR, id)
    root.hidden = true
    const status = document.createElement('p')
    status.setAttribute(STATUS_ATTR, '')
    status.hidden = true
    const log = document.createElement('pre')
    log.setAttribute(LOG_ATTR, '')
    log.hidden = true
    root.append(status, log)
    const surface: Surface = { id, root, status, log, generation: 0 }
    surfaces.set(id, surface)
    element.append(root)
    return surface
  }

  /** Stop draining a guest's relayed notifications. */
  const stopNotifyPoll = (surface: Surface): void => {
    if (surface.timer === undefined) return
    window.clearInterval(surface.timer)
    surface.timer = undefined
  }

  /** Stop the periodic snapshot of a guest. */
  const stopStorageTimer = (surface: Surface): void => {
    if (surface.storageTimer === undefined) return
    window.clearInterval(surface.storageTimer)
    surface.storageTimer = undefined
  }

  /** Replay a guest's relayed notifications on the app document while it lives. */
  const startNotifyPoll = (surface: Surface, generation: number): void => {
    stopNotifyPoll(surface)
    surface.timer = window.setInterval(() => {
      const guest = surface.guest
      if (generation !== surface.generation || guest === undefined) {
        stopNotifyPoll(surface)
        return
      }
      void drainRemoteNotifications(guest)
        .then((items) => {
          if (generation !== surface.generation) return
          for (const item of items) playRemoteNotification(item)
        })
        .catch(() => { /* a destroyed guest just stops relaying */ })
    }, REMOTE_NOTIFY_POLL_MS)
  }

  /** Remove a surface's guest, release its lease, and stop relaying its notifications. */
  const destroyGuest = (surface: Surface): void => {
    imageMenu.close()
    textMenu.close()
    stopNotifyPoll(surface)
    stopStorageTimer(surface)
    const guest = surface.guest
    const lease = surface.lease
    surface.guest = undefined
    surface.lease = undefined
    surface.title = undefined
    surface.save = undefined
    guest?.remove()
    // Nothing but this surface's own guest may ever sit in it.
    for (const stray of surface.root.querySelectorAll('webview')) stray.remove()
    if (lease !== undefined) release(lease)
  }

  /**
   * Save one surface's guest storage before it is destroyed.
   *
   * A restart destroys the guest, so the page's last writes never produce a
   * `did-stop-loading` event; the flush captures them. It waits at most
   * {@link GUEST_STORAGE_FLUSH_TIMEOUT_MS}: a hung guest must not hold up the
   * teardown, and a failed write is already swallowed by the snapshot save.
   * @param surface - the surface about to lose its guest.
   * @returns a promise that settles at the write end or the deadline, never rejects.
   */
  const flushGuestStorage = (surface: Surface): Promise<void> => {
    const save = surface.save
    if (save === undefined) return Promise.resolve()
    return withDeadline(save(), GUEST_STORAGE_FLUSH_TIMEOUT_MS)
  }

  /**
   * Start a transition on one tab's surface: once any pending storage flush and
   * earlier teardown are done, drop its guest and clear its picture, then reveal
   * the surface when it is the active tab.
   *
   * The fast path stays synchronous: with no ready guest to flush there is
   * nothing to wait for, so a placeholder replaces its guest before the caller
   * continues. A ready guest is flushed first, and every transition on one
   * surface waits for the previous one, so no two teardowns overlap.
   * @param keepLog - keep the surface's connection log (a failure keeps it).
   */
  const beginTransition = (id: string, status: string, keepLog = false): SurfaceTransition => {
    const surface = surfaceOf(id)
    surface.generation += 1
    stopStorageTimer(surface)
    const generation = surface.generation
    const destroy = (): void => {
      if (generation !== surface.generation) return
      destroyGuest(surface)
      setStatus(surface, status)
      if (!keepLog) setLog(surface, [])
      if (activeId === id) showActive(id)
    }
    const prior = surface.teardown
    if (prior === undefined && surface.save === undefined) {
      destroy()
      return { surface, generation, immediate: true, settled: Promise.resolve() }
    }
    const settled = (prior ?? Promise.resolve())
      .then(async () => {
        if (generation !== surface.generation) return
        await flushGuestStorage(surface)
        destroy()
      })
      .catch(() => { /* a failed teardown step must not block later transitions */ })
    surface.teardown = settled
    void settled.then(() => {
      if (surface.teardown === settled) surface.teardown = undefined
    })
    return { surface, generation, immediate: false, settled }
  }

  /** Acquire a lease for the target and attach its guest to the surface. */
  const mount = async (surface: Surface, target: RemoteTarget, generation: number): Promise<void> => {
    let reservation: DesktopBrowserReservation
    try {
      reservation = await bridge.acquire(target.account)
    } catch (error: unknown) {
      if (generation === surface.generation) setStatus(surface, `${target.title} 连接失败：${message(error)}`)
      return
    }
    if (generation !== surface.generation) {
      release(reservation.lease)
      return
    }
    surface.lease = reservation.lease
    const webview = document.createElement('webview') as WebviewElement
    // The shell attaches a guest only for this exact src + partition pair, once
    // per lease: `about:blank#<lease>` is the approved bootstrap document.
    webview.setAttribute('name', reservation.lease)
    webview.setAttribute('partition', reservation.partition)
    webview.setAttribute('src', `about:blank#${reservation.lease}`)
    webview.setAttribute('aria-label', target.title)
    // The bootstrap document is the first ready document; the target document and
    // every reload after it follow. Only the target document takes part in the
    // guest-storage snapshot.
    let targetRequested = false
    let targetReady = false
    let restoring = false
    /** A stop event arrived while the restore was in flight; save after it settles. */
    let pendingSave = false
    /** The snapshot write in flight, so a later request joins it instead of overlapping. */
    let saving: Promise<void> | undefined
    /** Write the guest's current localStorage; a second call joins the write in flight. */
    const writeSnapshot = (): Promise<void> => {
      if (!targetReady || restoring) return Promise.resolve()
      if (saving !== undefined) return saving
      const storage = applicationStorage()
      if (storage === undefined) return Promise.resolve()
      saving = saveGuestStorageSnapshot({ tabId: surface.id, storage, webview })
        .then(
          () => undefined,
          () => undefined,
        )
        .then(() => {
          saving = undefined
        })
      return saving
    }
    /** Save on a load stop, a periodic tick, or a restore settle; defer while restoring. */
    const requestSave = (): void => {
      if (generation !== surface.generation || !targetReady) return
      if (restoring) {
        pendingSave = true
        return
      }
      void writeSnapshot()
    }
    /** Clear the restore guard and run a save deferred by the restore. */
    const settleRestore = (): void => {
      restoring = false
      if (!pendingSave) return
      pendingSave = false
      requestSave()
    }
    /**
     * Snapshot a ready guest on an interval. A restart or close destroys the guest
     * without a final load-stop event, so the periodic write bounds what a session
     * can lose while the pre-teardown flush covers the common "edit, then restart"
     * path.
     */
    const startStorageTimer = (): void => {
      if (surface.storageTimer !== undefined) return
      surface.storageTimer = window.setInterval(() => {
        if (generation !== surface.generation) {
          stopStorageTimer(surface)
          return
        }
        requestSave()
      }, GUEST_STORAGE_SAVE_INTERVAL_MS)
    }
    webview.addEventListener('dom-ready', () => {
      if (generation !== surface.generation) return
      if (!targetRequested) {
        targetRequested = true
        void webview.loadURL(target.url).catch((error: unknown) => {
          if (generation === surface.generation) setStatus(surface, `${target.title} 加载失败：${message(error)}`)
        })
        return
      }
      // The target document is ready (again, after a restore reload): write the
      // snapshot's missing keys back. The guest's own sessionStorage marker makes
      // the post-reload pass a no-op, so one document restores and reloads once.
      targetReady = true
      const storage = applicationStorage()
      if (storage === undefined) return
      // From here on the surface can be flushed by a teardown, and its guest is
      // snapshotted on the periodic interval.
      surface.save = writeSnapshot
      startStorageTimer()
      restoring = true
      void restoreGuestStorage({
        tabId: surface.id,
        storage,
        webview,
        reload: () => {
          if (generation === surface.generation) webview.reload()
        },
      })
        .then(settleRestore)
        .catch(settleRestore)
    })
    // The guest cannot carry a preload (the shell strips webview preferences), so
    // the notification and clipboard shims are installed from here at every ready
    // document — the guest session denies their permissions, and the page-level
    // relays are the remaining ways to surface them (see notify-relay/clipboard-relay)
    // with the clipboard async write falling back to execCommand('copy').
    webview.addEventListener('dom-ready', () => {
      if (generation !== surface.generation) return
      void installNotifyShim(webview).catch(() => { /* the relay is best-effort */ })
      void installClipboardShim(webview).catch(() => { /* the relay is best-effort */ })
    })
    webview.addEventListener('did-start-loading', () => {
      if (generation === surface.generation) setStatus(surface, `正在连接 ${target.title}…`)
    })
    // A stop event for the bootstrap document arrives while the target is still
    // loading; only a genuinely idle guest clears the status.
    webview.addEventListener('did-stop-loading', () => {
      if (generation === surface.generation && !webview.isLoading()) setStatus(surface, undefined)
      requestSave()
    })
    webview.addEventListener('did-fail-load', (event) => {
      const failure = event as LoadFailureEvent
      if (generation === surface.generation && failure.isMainFrame && failure.errorCode !== ERR_ABORTED) {
        setStatus(surface, `${target.title} 加载失败：${failure.errorDescription || String(failure.errorCode)}`)
      }
    })
    // The guest's page title is the harness document title (the DocumentTitle
    // component's `会话标题 — 产品标题`); the application window shows it while
    // this tab covers the native UI. An empty title means no page title yet, so
    // the active tab falls back to the native title.
    webview.addEventListener('page-title-updated', (event) => {
      if (generation !== surface.generation) return
      // The DOM event carries the guest's title; `getTitle()` covers the hosts or
      // versions that only fire the notification.
      const reported = (event as PageTitleEvent).title
      const title = typeof reported === 'string' ? reported : (webview.getTitle?.() ?? '')
      surface.title = title
      if (surface.id === activeId) windowTitle.showRemote(title)
    })
    // Electron shows no default menu for a guest, so a preview image, selected
    // text, and an editable field all get none. Images run their capture in the
    // guest and write the clipboard from this document (image-menu.ts). Everything
    // else rebuilds the primary window's edit/copy menu and runs the command
    // through the guest (text-menu.ts). A superseded guest must not open a menu.
    webview.addEventListener('context-menu', (event) => {
      if (generation !== surface.generation) return
      const params = (event as ContextMenuEvent).params
      if (params === undefined) return
      const rect = webview.getBoundingClientRect()
      const x = typeof params.x === 'number' ? params.x : 0
      const y = typeof params.y === 'number' ? params.y : 0
      if (params.mediaType === 'image') {
        imageMenu.open({
          x: rect.left + x,
          y: rect.top + y,
          image: readGuestImage(webview, {
            x,
            y,
            srcURL: typeof params.srcURL === 'string' ? params.srcURL : '',
          }),
        })
        return
      }
      const selectionText = typeof params.selectionText === 'string' ? params.selectionText : ''
      const editable = params.isEditable === true
      if (!editable && selectionText.length === 0) return
      textMenuGuest = webview
      textMenu.open({
        x: rect.left + x,
        y: rect.top + y,
        editable,
        selectionText,
        flags: params.editFlags,
      })
    })
    surface.guest = webview
    surface.root.append(webview)
    // Hand keyboard focus to the shown guest (the same cause class the parity
    // doc lists for the remote copy/notification defects); a click inside the
    // page re-focuses it anyway, this covers the pre-interaction state. A guest
    // mounted while its tab is in the background keeps the current focus.
    if (surface.id === activeId) webview.focus()
    startNotifyPoll(surface, generation)
  }

  return {
    element,
    activate(id: string): void {
      showActive(id)
    },
    hasGuest(id: string): boolean {
      const surface = surfaces.get(id)
      // A teardown that is still flushing its snapshot has already given up the
      // guest: reporting it would make a caller skip the reconnect it needs.
      return surface?.guest !== undefined && surface.teardown === undefined
    },
    open(id: string, title: string): void {
      void beginTransition(id, `正在连接 ${title}…`)
    },
    fail(id: string, text: string): void {
      void beginTransition(id, text, true)
    },
    setLog: (id: string, lines: readonly string[]): void => {
      setLog(surfaceOf(id), lines)
    },
    show(id: string, target: RemoteTarget): void {
      const transition = beginTransition(id, `正在连接 ${target.title}…`)
      if (transition.immediate) {
        void mount(transition.surface, target, transition.generation)
        return
      }
      void transition.settled.then(() => {
        if (transition.generation !== transition.surface.generation) return
        void mount(transition.surface, target, transition.generation)
      })
    },
    unload(id: string): void {
      const surface = surfaces.get(id)
      if (surface === undefined) return
      surface.generation += 1
      stopStorageTimer(surface)
      const generation = surface.generation
      const remove = (): void => {
        if (generation !== surface.generation) return
        destroyGuest(surface)
        surface.root.remove()
        surfaces.delete(id)
        if (activeId === id) showActive(undefined)
      }
      const prior = surface.teardown
      if (prior === undefined && surface.save === undefined) {
        remove()
        return
      }
      const settled = (prior ?? Promise.resolve())
        .then(async () => {
          if (generation !== surface.generation) return
          await flushGuestStorage(surface)
          remove()
        })
        .catch(() => { /* a failed teardown step must not block later transitions */ })
      surface.teardown = settled
      void settled.then(() => {
        if (surface.teardown === settled) surface.teardown = undefined
      })
    },
    removeStoredState(id: string): void {
      const storage = applicationStorage()
      if (storage === undefined) return
      const remove = (): void => {
        removeGuestStorageSnapshot({ tabId: id, storage })
      }
      // A closing tab's guest is flushed before it is destroyed, so the pending
      // save would recreate the snapshot after this call. Delete it once the
      // teardown settles.
      const teardown = surfaces.get(id)?.teardown
      if (teardown === undefined) {
        remove()
        return
      }
      void teardown.then(remove)
    },
    hide(): void {
      showActive(undefined)
    },
    dispose(): void {
      imageMenu.dispose()
      textMenu.dispose()
      textMenuGuest = undefined
      for (const surface of surfaces.values()) {
        surface.generation += 1
        destroyGuest(surface)
        surface.root.remove()
      }
      surfaces.clear()
      activeId = undefined
      element.remove()
      setCover(false)
      // The layer stops covering the application, so the window title returns to
      // the native UI's title before the title layer is released.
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
 * @returns the application document's own localStorage, or undefined outside a
 * browser document or when the document denies storage access.
 */
function applicationStorage(): GuestStorageArea | undefined {
  try {
    const candidate: unknown = Reflect.get(globalThis, 'localStorage')
    if (typeof candidate !== 'object' || candidate === null) return undefined
    const record: Record<string, unknown> = candidate as Record<string, unknown>
    if (
      typeof record.getItem !== 'function' ||
      typeof record.setItem !== 'function' ||
      typeof record.removeItem !== 'function'
    ) {
      return undefined
    }
    return candidate as GuestStorageArea
  } catch {
    // A sandboxed or storage-denied document has no usable localStorage.
    return undefined
  }
}

/**
 * Wait for `work` or the deadline, whichever comes first.
 * @param work - an operation that may settle later; its rejection is swallowed.
 * @param milliseconds - the maximum time to wait.
 * @returns a promise that never rejects.
 */
function withDeadline(work: Promise<void>, milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      resolve()
    }
    const timer = window.setTimeout(finish, milliseconds)
    void work.then(finish, finish)
  })
}

/**
 * Strip a launch token from anything rendered.
 *
 * The remote half documents that its launch token never enters the connection
 * log, but its ready line and its launch-URL failures can carry the full
 * `?token=...` URL. The panel is a rendering surface, so it never shows the
 * secret even while that source is being fixed.
 * @param value - one status or log line.
 * @returns the line with every `token=` value masked.
 */
function redact(value: string): string {
  return value.replace(/([?&]token=)[^\s&"']+/gi, '$1***')
}
