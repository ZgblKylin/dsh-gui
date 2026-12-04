/**
 * The application-document overlay gate for the main-process view layer.
 *
 * A `WebContentsView` is composited above the application document, so any
 * application-document overlay that reaches into the content area would be
 * covered by it. The tab strip's action menu, the `+` connection panel, and the
 * connection settings panel all drop down from the caption band; while one is
 * open the gate suspends the view layer and lets the overlay paint over the
 * layer's opaque placeholder instead.
 *
 * Overlays overlap (the settings panel opens from inside the `+` panel, and a
 * menu can be opened while the panel is up), so the gate keeps every open
 * overlay by name and only crosses the boundary once: the first overlay suspends,
 * the last one resumes. The layer itself treats a repeated `suspend` as a state
 * marker, which makes the gate's calls safe regardless of ordering.
 */
import type { RemoteView } from './view-contract.ts'

/** The gate's public surface. */
export interface OverlayGate {
  /**
   * Record one named overlay as open or closed.
   * @param name - stable overlay name; every open/close pair must use the same name.
   * @param open - whether the overlay is now visible.
   */
  set(name: string, open: boolean): void
  /**
   * Re-apply the suspended state after the active tab changed (or a view mounted).
   * A no-op while no overlay is open.
   */
  sync(): void
}

/** What the gate needs from the view layer. */
export type OverlayView = Pick<RemoteView, 'suspend' | 'resume'>

/**
 * Create the gate.
 * @param view - the view layer whose active view is covered.
 * @param active - current active tab id; undefined reveals the native UI.
 * @returns the gate.
 */
export function createOverlayGate(view: OverlayView, active: () => string | undefined): OverlayGate {
  /** Names of the overlays that are open right now. */
  const open = new Set<string>()
  /** The tab the view was suspended for; undefined while the layer is not suspended. */
  let suspendedFor: string | undefined

  /** Cross the covered boundary at most once per open/close run. */
  const reconcile = (): void => {
    if (open.size === 0) {
      const target = suspendedFor
      if (target === undefined) return
      suspendedFor = undefined
      view.resume(active() ?? target)
      return
    }
    const id = active()
    // No remote tab is shown: there is no view to hide, and the next activation
    // asks the gate to sync, which suspends the tab that became active.
    if (id === undefined || suspendedFor !== undefined) return
    suspendedFor = id
    view.suspend(id)
  }

  return {
    set(name: string, isOpen: boolean): void {
      if (isOpen) open.add(name)
      else open.delete(name)
      reconcile()
    },
    sync(): void {
      if (open.size === 0) return
      // A tab switched while the overlay stayed open: hide the newly active view
      // as well, because `activate` skipped its reveal under the gate anyway.
      if (suspendedFor === undefined) reconcile()
    },
  }
}
