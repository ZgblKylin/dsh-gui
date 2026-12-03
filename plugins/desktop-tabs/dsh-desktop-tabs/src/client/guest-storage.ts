/**
 * Remote-guest localStorage preservation across application restarts.
 *
 * The desktop shell gives every remote tab's `<webview>` a per-process storage
 * partition (`dsh-sidebar-browser-${randomUUID()}`, with no `persist:` prefix)
 * and strips the preferences the renderer passes before forcing that partition
 * (`deepseek-harness/apps/desktop/src/browser-guests.ts`). The plugin cannot change
 * the partition from the renderer process, so a guest's `localStorage` would be
 * lost on every restart together with its cookie jar.
 *
 * This module carries the guest's `localStorage` itself. The plugin's client half
 * runs on the stable application origin (`dsh-app://app`), so it keeps one
 * snapshot per tab in its own `localStorage` and moves it through the only stable
 * embedder → guest channel: `webview.executeJavaScript` evaluated in the guest's
 * own origin (the same channel as the notification and clipboard relays).
 *
 * Recovery writes back only the keys the guest is missing and asks the caller to
 * reload once, because page scripts may already have read the empty storage before
 * the embedder got the chance to restore it. A marker in the guest's
 * `sessionStorage` (which survives a reload of the same document) stops the
 * restored document from restoring and reloading again. The snapshot is accepted
 * for any port on the recorded scheme and host: an SSH tunnel or a WSL forwarding
 * port changes between connections, while the remote front end stays the same.
 *
 * Every operation takes its guest channel, its storage, and its reload callback
 * as parameters: the module never reads a global, never throws, and reports a
 * single diagnostic in its result instead.
 */

/** Key prefix of one tab's snapshot in the application document's localStorage. */
export const GUEST_STORAGE_KEY_PREFIX = 'dsh.desktop-tabs.guest-storage.v1:'

/** Marker the guest carries in its `sessionStorage` after one restore. */
export const GUEST_STORAGE_MARKER_KEY = '__dshDesktopTabsGuestStorageRestored'

/** Largest serialized snapshot accepted for one tab, in UTF-8 bytes. */
export const GUEST_STORAGE_LIMIT_BYTES = 256 * 1024

/** How often a ready guest's localStorage is snapshotted, in milliseconds. */
export const GUEST_STORAGE_SAVE_INTERVAL_MS = 2000

/** Deadline for the snapshot taken before a guest is torn down, in milliseconds. */
export const GUEST_STORAGE_FLUSH_TIMEOUT_MS = 800

/** The Web Storage subset used by the application document's localStorage. */
export interface GuestStorageArea {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/** The guest evaluation channel (`<webview>.executeJavaScript`). */
export interface GuestStorageHost {
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
}

/** One tab's saved guest storage. */
export interface GuestStorageSnapshot {
  /** The guest's `location.origin` at snapshot time; checked before a restore and named in diagnostics. */
  readonly origin: string
  /** The guest's localStorage entries, verbatim. */
  readonly entries: Readonly<Record<string, string>>
  /** Snapshot time, in milliseconds since the epoch. */
  readonly updatedAt: number
}

/** Inputs to {@link saveGuestStorageSnapshot}. */
export interface GuestStorageSaveOptions {
  /** Tab whose snapshot is written. */
  readonly tabId: string
  /** The application document's own localStorage. */
  readonly storage: GuestStorageArea
  /** The guest to read. */
  readonly webview: GuestStorageHost
  /** Snapshot timestamp; defaults to `Date.now()`. */
  readonly updatedAt?: number
}

/** Outcome of {@link saveGuestStorageSnapshot}; a failure keeps the earlier snapshot. */
export interface GuestStorageSaveResult {
  /** Whether the snapshot replaced the stored one. */
  readonly saved: boolean
  /** Number of localStorage keys in the snapshot. */
  readonly keys: number
  /** UTF-8 size of the serialized snapshot. */
  readonly bytes: number
  /** The single reason nothing was stored, when {@link saved} is false. */
  readonly diagnostic?: string
}

/** Inputs to {@link restoreGuestStorage}. */
export interface GuestStorageRestoreOptions {
  /** Tab whose snapshot is restored. */
  readonly tabId: string
  /** The application document's own localStorage. */
  readonly storage: GuestStorageArea
  /** The guest to write into. */
  readonly webview: GuestStorageHost
  /** Reload the guest once after keys were written. */
  reload(): void
}

/** Outcome of {@link restoreGuestStorage}. */
export interface GuestStorageRestoreResult {
  /** Whether at least one key was written into the guest. */
  readonly written: boolean
  /** Number of keys written into the guest. */
  readonly keys: number
  /** Whether the caller's reload callback ran. */
  readonly reloaded: boolean
  /** The single reason nothing was written, or the reload failed. */
  readonly diagnostic?: string
}

/** Inputs to {@link removeGuestStorageSnapshot}. */
export interface GuestStorageRemoveOptions {
  /** Tab whose snapshot is deleted. */
  readonly tabId: string
  /** The application document's own localStorage. */
  readonly storage: GuestStorageArea
}

/**
 * The guest script that reads the whole localStorage of its own origin.
 *
 * Written as ES2017 with string concatenation only (no template literals), like
 * `NOTIFY_SHIM_SOURCE`, so the source stays independent of any bundler
 * transformation. It returns `{ origin, entries }` and never throws.
 */
const GUEST_READ_SCRIPT = [
  '(function readGuestStorage() {',
  '  try {',
  '    var storage = window.localStorage;',
  '    var entries = {};',
  '    for (var i = 0; i < storage.length; i += 1) {',
  '      var key = storage.key(i);',
  '      if (typeof key === "string") entries[key] = storage.getItem(key);',
  '    }',
  '    return { origin: String(location.origin), entries: entries };',
  '  } catch (e) {',
  '    return null;',
  '  }',
  '}())',
].join('\n')

/**
 * The guest script that writes the snapshot's missing keys back.
 *
 * The script accepts the snapshot only on the recorded scheme and host (the port
 * may differ), checks the `sessionStorage` marker, writes the marker before the
 * first key, and skips keys the guest already has. It returns the number of keys
 * it wrote and the origin it ran at, so the caller reloads only when something
 * changed.
 */
const GUEST_RESTORE_SCRIPT = [
  '(function restoreGuestStorage(entries, markerKey, origin) {',
  '  function hostOf(value) {',
  '    try {',
  '      var parsed = new URL(value);',
  '      return parsed.protocol + "//" + parsed.hostname;',
  '    } catch (e) {',
  '      return null;',
  '    }',
  '  }',
  '  try {',
  '    var currentOrigin = String(location.origin);',
  '    var currentHost = hostOf(currentOrigin);',
  '    var snapshotHost = hostOf(origin);',
  '    if (!currentHost || !snapshotHost || currentHost !== snapshotHost) {',
  '      return { restored: 0, origin: currentOrigin, hostMismatch: true, host: currentHost || currentOrigin };',
  '    }',
  '    var session = window.sessionStorage;',
  '    try {',
  '      if (session.getItem(markerKey) === "1") return { restored: 0, origin: currentOrigin };',
  '    } catch (markerReadError) {}',
  '    var storage = window.localStorage;',
  '    var keys = [];',
  '    var values = [];',
  '    for (var key in entries) {',
  '      if (!Object.prototype.hasOwnProperty.call(entries, key)) continue;',
  '      if (storage.getItem(key) === null) {',
  '        keys.push(key);',
  '        values.push(entries[key]);',
  '      }',
  '    }',
  '    if (keys.length === 0) return { restored: 0, origin: currentOrigin };',
  '    try { session.setItem(markerKey, "1"); } catch (markerWriteError) {}',
  '    var restored = 0;',
  '    for (var i = 0; i < keys.length; i += 1) {',
  '      try {',
  '        storage.setItem(keys[i], values[i]);',
  '        restored += 1;',
  '      } catch (writeError) {}',
  '    }',
  '    return { restored: restored, origin: currentOrigin };',
  '  } catch (e) {',
  '    return { restored: 0 };',
  '  }',
  '}(',
].join('\n')

/**
 * Compose the application-localStorage key holding one tab's snapshot.
 * @param tabId - the tab whose snapshot is addressed.
 * @returns the key, prefixed with {@link GUEST_STORAGE_KEY_PREFIX}.
 */
export function guestStorageKey(tabId: string): string {
  return GUEST_STORAGE_KEY_PREFIX + tabId
}

/**
 * Store the guest's current localStorage as the tab's snapshot.
 *
 * Reads the guest through `executeJavaScript`, stores `{ origin, entries,
 * updatedAt }` in the application document's localStorage, and never throws: an
 * unavailable guest, a refused application-storage write, and a snapshot over
 * {@link GUEST_STORAGE_LIMIT_BYTES} all return `saved: false` with one diagnostic
 * and leave any earlier snapshot in place.
 * @param options - tab id, application storage, guest channel, and timestamp.
 * @returns whether the snapshot was stored, with its key count and UTF-8 size.
 */
export async function saveGuestStorageSnapshot(
  options: GuestStorageSaveOptions,
): Promise<GuestStorageSaveResult> {
  let value: unknown
  try {
    value = await options.webview.executeJavaScript(GUEST_READ_SCRIPT, false)
  } catch {
    return { saved: false, keys: 0, bytes: 0, diagnostic: 'the guest did not answer the storage read' }
  }
  const read = parseGuestRead(value)
  if (read === undefined) {
    return { saved: false, keys: 0, bytes: 0, diagnostic: 'the guest has no readable localStorage' }
  }
  const keys = Object.keys(read.entries).length
  const snapshot: GuestStorageSnapshot = {
    origin: read.origin,
    entries: read.entries,
    updatedAt: options.updatedAt ?? Date.now(),
  }
  const serialized = JSON.stringify(snapshot)
  const bytes = utf8Bytes(serialized)
  if (bytes > GUEST_STORAGE_LIMIT_BYTES) {
    return {
      saved: false,
      keys,
      bytes,
      diagnostic: `the snapshot needs ${bytes} bytes; the limit is ${GUEST_STORAGE_LIMIT_BYTES} bytes`,
    }
  }
  try {
    options.storage.setItem(guestStorageKey(options.tabId), serialized)
  } catch {
    return { saved: false, keys, bytes, diagnostic: 'the application storage refused the snapshot' }
  }
  return { saved: true, keys, bytes }
}

/**
 * Write the tab's missing snapshot keys back into the guest.
 *
 * The snapshot is read from the application document's localStorage; every key
 * the guest already holds keeps its current value. When at least one key was
 * written, the injected reload runs once so page scripts observe the restored
 * storage; a marker in the guest's `sessionStorage` makes a later call on the
 * reloaded document a no-op. A guest on another scheme or host than the snapshot
 * is left untouched and diagnosed; a different port is accepted. Never throws.
 * @param options - tab id, application storage, guest channel, and reload callback.
 * @returns whether keys were written, how many, and whether the reload ran.
 */
export async function restoreGuestStorage(
  options: GuestStorageRestoreOptions,
): Promise<GuestStorageRestoreResult> {
  const snapshot = readSnapshot(options.storage, options.tabId)
  if (snapshot === undefined) {
    return { written: false, keys: 0, reloaded: false, diagnostic: 'this tab has no snapshot' }
  }
  let value: unknown
  try {
    value = await options.webview.executeJavaScript(restoreScript(snapshot), false)
  } catch {
    return { written: false, keys: 0, reloaded: false, diagnostic: 'the guest did not answer the storage restore' }
  }
  const outcome = parseRestoreOutcome(value)
  if (outcome.restored === 0) {
    const diagnostic =
      outcome.hostMismatch
        ? `the guest host changed to ${outcome.host ?? 'another host'}; the snapshot was not migrated`
        : undefined
    return { written: false, keys: 0, reloaded: false, ...(diagnostic === undefined ? {} : { diagnostic }) }
  }
  try {
    options.reload()
  } catch {
    return { written: true, keys: outcome.restored, reloaded: false, diagnostic: 'the guest refused the reload' }
  }
  return { written: true, keys: outcome.restored, reloaded: true }
}

/**
 * Delete one tab's snapshot and leave every other tab's snapshot untouched.
 * @param options - tab id and the application document's localStorage.
 * @returns nothing; a refused removal is swallowed.
 */
export function removeGuestStorageSnapshot(options: GuestStorageRemoveOptions): void {
  try {
    options.storage.removeItem(guestStorageKey(options.tabId))
  } catch {
    // Storage being unavailable must not break closing a tab.
  }
}

/** Build the restore script with the snapshot's entries and origin spliced in as JSON. */
function restoreScript(snapshot: GuestStorageSnapshot): string {
  return (
    GUEST_RESTORE_SCRIPT +
    JSON.stringify(snapshot.entries) +
    ', ' +
    JSON.stringify(GUEST_STORAGE_MARKER_KEY) +
    ', ' +
    JSON.stringify(snapshot.origin) +
    '))'
  )
}

/** @returns the guest's read result, or undefined when its shape is unusable. */
function parseGuestRead(value: unknown): { origin: string; entries: Record<string, string> } | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record: Record<string, unknown> = value as Record<string, unknown>
  if (typeof record.origin !== 'string') return undefined
  const rawEntries = record.entries
  if (typeof rawEntries !== 'object' || rawEntries === null) return undefined
  const entries: Record<string, string> = {}
  for (const [key, entry] of Object.entries(rawEntries as Record<string, unknown>)) {
    if (typeof entry !== 'string') return undefined
    entries[key] = entry
  }
  return { origin: record.origin, entries }
}

/** @returns the guest's restore result: key count, host mismatch, and reported host. */
function parseRestoreOutcome(value: unknown): { restored: number; hostMismatch: boolean; host?: string } {
  if (typeof value !== 'object' || value === null) return { restored: 0, hostMismatch: false }
  const record: Record<string, unknown> = value as Record<string, unknown>
  const restored: unknown = record.restored
  const host: unknown = record.host
  return {
    restored:
      typeof restored === 'number' && Number.isFinite(restored) && restored > 0 ? Math.floor(restored) : 0,
    hostMismatch: record.hostMismatch === true,
    ...(typeof host === 'string' ? { host } : {}),
  }
}

/** @returns the parsed snapshot for one tab, or undefined when absent or invalid. */
function readSnapshot(storage: GuestStorageArea, tabId: string): GuestStorageSnapshot | undefined {
  let raw: string | null
  try {
    raw = storage.getItem(guestStorageKey(tabId))
  } catch {
    return undefined
  }
  if (raw === null) return undefined
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  const record: Record<string, unknown> = value as Record<string, unknown>
  if (typeof record.origin !== 'string') return undefined
  if (typeof record.updatedAt !== 'number' || !Number.isFinite(record.updatedAt)) return undefined
  const rawEntries = record.entries
  if (typeof rawEntries !== 'object' || rawEntries === null) return undefined
  const entries: Record<string, string> = {}
  for (const [key, entry] of Object.entries(rawEntries as Record<string, unknown>)) {
    if (typeof entry !== 'string') return undefined
    entries[key] = entry
  }
  return { origin: record.origin, entries, updatedAt: record.updatedAt }
}

/** @returns the UTF-8 byte length of one string. */
function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length
}
