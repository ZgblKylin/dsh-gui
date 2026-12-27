/**
 * dsh-gui — build and launch the Electron desktop app from source.
 *
 * The desktop app is a second product beside the Tauri shell: it compiles the
 * pinned `deepseek-harness` submodule with Electron, needs its own full
 * dependency tree, the Electron binary and electron-builder's toolset. The chain
 * therefore works in a dedicated checkout and keeps every artifact under the
 * runtime root, so the repository root stays free of build products:
 *
 *   <runtime-root>/.desktop/source             harness checkout to build
 *   <runtime-root>/.desktop/source-revision.json  commit that checkout holds
 *   <runtime-root>/.desktop/shim-target        desktop shim cargo target
 *   <runtime-root>/desktop                     landed unpacked app
 *   <runtime-root>/dsh-gui-desktop.exe         landed console-less shim
 *   <runtime-root>/.dsh/profiles/desktop       desktop profile the plugins install into
 *   <runtime-root>/.cache/electron             Electron binary cache
 *   <runtime-root>/.cache/electron-builder     electron-builder toolset cache
 *
 * `npm run build` never enters this chain: it costs a full dependency install
 * (about 1.8 GB) and an unpacked app of about 1 GB, while the Tauri shell and
 * the plugins share neither. `npm run build:desktop` runs the chain and
 * `npm run desktop` launches the landed app.
 *
 * Run this outside a strict sandbox: the source sync uses git's local transport
 * (a shell script on Windows), and the packaging step runs electron-builder.
 */

import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import {
  HARNESS,
  IS_WINDOWS,
  PLUGINS,
  ROOT,
  RUNTIME_ROOT,
  STORE,
  WEB_HOME,
  bootstrapPnpm,
  cargoToolchainEnv,
  pinnedPath,
  pnpm,
  pnpmEntry,
  resolveCargo,
  run,
} from './toolchain.mjs'
import { submoduleRevision, submoduleVersion } from './harness-runtime.mjs'
import { reportIncompatiblePlugins } from './plugin-install.mjs'
import { removeTree } from './remove-tree.mjs'

/** Desktop build workspace under the runtime root. */
const DESKTOP_ROOT = join(RUNTIME_ROOT, '.desktop')
/** Out-of-tree checkout of the pinned submodule that this chain builds. */
const SOURCE = join(DESKTOP_ROOT, 'source')
/** Records the commit the source checkout holds. */
const SOURCE_REVISION_FILE = join(DESKTOP_ROOT, 'source-revision.json')
/** Where the unpacked app lands, as the runtime-root `desktop/` directory. */
const LANDING = join(RUNTIME_ROOT, 'desktop')
/** Entry executable of the landed app. */
const APP_EXE = 'DeepSeek Harness.exe'
/** Main-process module that registers the self-hosted tab view layer. */
const TABS_VIEW_MODULE = join(ROOT, 'desktop', 'tabs-view', 'main.mjs')
/** Directory under the app's `resources` that holds the landed copy of the module. */
const TABS_VIEW_RESOURCE_DIR = 'dsh-gui-tabs'
/** Landed copy the patched main process imports when no override is set. */
const LANDED_TABS_VIEW_MODULE = join(LANDING, 'resources', TABS_VIEW_RESOURCE_DIR, 'main.mjs')
/**
 * Variables a parent DSH runtime exports for its own host process. The app sets
 * its own values; inherited copies name the parent's installation, profile and
 * session, and `ELECTRON_RUN_AS_NODE` makes Electron read GUI switches as Node
 * options.
 */
const INHERITED_HOST_VARIABLES = [
  'ELECTRON_RUN_AS_NODE',
  'DSH_INSTALL_DIR',
  'DSH_NODE_EXECUTABLE',
  'DSH_PROFILE',
  'DSH_PROFILE_DIR',
  'DSH_SESSION_ID',
  'DSH_SHELL',
  'DSH_WEB_URL',
]
/** electron-builder output of the unpacked win-x64 build. */
const UNPACKED = join(SOURCE, 'apps', 'desktop', '.desktop-build', 'targets', 'win-x64', 'unsigned-artifacts', 'win-unpacked')
/** Package environment the desktop packaging chain reads (`apps/desktop/.env.windows`). */
const PACKAGE_ENV_FILE = join(SOURCE, 'apps', 'desktop', '.env.windows')
const ELECTRON_CACHE = join(RUNTIME_ROOT, '.cache', 'electron')
const BUILDER_CACHE = join(RUNTIME_ROOT, '.cache', 'electron-builder')
/** Archived toolsets whose downloads can be served by a registry mirror, and how each is configured. */
const DOWNLOAD_SOURCES = {
  electron: { environmentVariable: 'ELECTRON_MIRROR', configKey: 'electron_mirror', project: 'electron' },
  builder: {
    environmentVariable: 'ELECTRON_BUILDER_BINARIES_MIRROR',
    configKey: 'electron_builder_binaries_mirror',
    project: 'electron-builder-binaries',
  },
}
/** Standalone crate of the console-less launcher that starts `npm run desktop`. */
const SHIM_MANIFEST = join(ROOT, 'src-shim', 'Cargo.toml')
/** Cargo target directory of the shim, kept inside the desktop workspace. */
const SHIM_TARGET = join(DESKTOP_ROOT, 'shim-target')
/** Where the shim lands: the runtime root, beside the Tauri entry exe. */
const SHIM_EXE = join(RUNTIME_ROOT, 'dsh-gui-desktop.exe')
/** The desktop app's own CLI, the only carrier allowed to manage its profile. */
const DESKTOP_CLI = join(LANDING, 'resources', 'runtime', 'cli', 'bin', IS_WINDOWS ? 'dsh.cmd' : 'dsh')
/** The desktop harness home the app creates when it starts for the first time. */
const DESKTOP_PROFILE = join(WEB_HOME, 'profiles', 'desktop')
/** Tauri crate root; it also builds the quick-assistant overlay host binary. */
const SRC_TAURI = join(ROOT, 'src-tauri')
/** Cargo binary name of the quick-assistant overlay host. */
const QUICK_ASSISTANT_BIN = 'dsh-quick-assistant'
/** Landed file name of the overlay host (`dsh-quick-assistant.exe` on Windows). */
const QUICK_ASSISTANT_FILE = IS_WINDOWS ? `${QUICK_ASSISTANT_BIN}.exe` : QUICK_ASSISTANT_BIN
/** Where the overlay host lands: the runtime root, beside the entry exe. */
const QUICK_ASSISTANT_EXE = join(RUNTIME_ROOT, QUICK_ASSISTANT_FILE)
/** How long the first app start may take to write the profile, in milliseconds. */
const PROFILE_INIT_TIMEOUT_MS = 120_000

/**
 * Local edits applied to the pinned source checkout while it is built, and
 * reverted afterwards.
 *
 * `packages/experimental/inspector/scripts/build-devtools.ts` publishes the
 * compiled DevTools tree with a bare directory `rename`, which Windows can
 * reject with `EPERM` while the freshly written tree is still being released.
 * The patch retries that rename and then copies the tree instead, because
 * writing files never needs a directory rename. Every anchor is a complete
 * single line and must match exactly once: an upstream edit fails the build
 * with the stale anchor named, rather than applying half a patch. Anchors stay
 * on one line so a CRLF checkout matches them as well.
 *
 * `prepare-dsh.ts` runs the packaged-runtime smoke, which asserts the packaged
 * runtime end to end. On hosts where that smoke's in-process host does not
 * shut down, the assertions all pass and then the stage never returns; setting
 * the patch's `env` variable skips that stage so the packaging chain can
 * finish, and the launched app is the end-to-end check instead.
 *
 * `package-target.ts` runs the same kind of smoke after electron-builder
 * (`smoke-packaged-runtime.ts`, the final packaging stage on Windows and
 * Linux), and it stops returning the same way once its own assertions pass.
 * Its `env` variable skips that one invocation; the two macOS call sites keep
 * their smoke, because the anchor they share is not unique.
 *
 * `app-cast/native/build.mjs` compiles the Windows window-capture helper, whose
 * C++/WinRT sources still include `<experimental/coroutine>`. MSVC 14.52
 * (Visual Studio 18) turns that include into a hard `STL1011` static assert
 * unless `_SILENCE_EXPERIMENTAL_COROUTINE_DEPRECATION_WARNINGS` is defined, so
 * the compiler invocation gains that define; it suppresses the assert only.
 *
 * `packages/client/modules/src/index.ts` streams package assets with
 * `fs.createReadStream`. Electron 44's asar layer answers ENOENT for every
 * archived file opened that way, while `readFileSync` reads the same entry, so
 * the package-asset route buffers the bytes with `readFileSync` instead. This
 * is the file that serves `/plugins/<package>/assets/*`, including the empty
 * artwork on the Plugins page.
 */
const SOURCE_PATCHES = [
  {
    file: 'packages/experimental/inspector/scripts/build-devtools.ts',
    replacements: [
      {
        before: "import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'",
        after: "import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'",
      },
      {
        before: 'let pending: Promise<{ files: number; bytes: number }> | undefined',
        after: [
          'let pending: Promise<{ files: number; bytes: number }> | undefined',
          '',
          '/**',
          ' * Publish the compiled tree into `lib/devtools`.',
          ' *',
          ' * Windows can refuse the directory rename with `EPERM` while a freshly',
          ' * written tree is still held, so the rename is retried with backoff; if it',
          ' * keeps failing, the tree is copied into place, because writing files never',
          ' * needs a directory rename.',
          ' */',
          'async function publish(source: string, target: string): Promise<void> {',
          "  const transient = new Set(['EPERM', 'EACCES', 'EBUSY'])",
          '  for (let attempt = 0; attempt < 8; attempt++) {',
          '    try {',
          '      await rename(source, target)',
          '      return',
          '    } catch (error) {',
          '      const code = (error as NodeJS.ErrnoException).code',
          '      if (code === undefined || !transient.has(code) || attempt === 7) break',
          '      console.warn(`DevTools publish: rename attempt ${attempt + 1} failed (${code}); retrying`)',
          '      await new Promise(resolve => setTimeout(resolve, 200 * (attempt + 1)))',
          '    }',
          '  }',
          '  await cp(source, target, { recursive: true })',
          '}',
        ].join('\n'),
      },
      {
        before: '    await rename(temporary, output)',
        after: '    await publish(temporary, output)',
      },
    ],
  },
  {
    file: 'apps/desktop/scripts/prepare-dsh.ts',
    env: 'DSH_SKIP_DESKTOP_RUNTIME_SMOKE',
    replacements: [
      {
        before: "    if (!process.argv.includes('--defer-runtime-smoke')) {",
        after: "    if (!process.argv.includes('--defer-runtime-smoke') && process.env.DSH_SKIP_DESKTOP_RUNTIME_SMOKE !== '1') {",
      },
    ],
  },
  {
    file: 'apps/desktop/scripts/package-target.ts',
    env: 'DSH_SKIP_DESKTOP_PACKAGE_SMOKE',
    replacements: [
      {
        before: [
          "    await execute(['exec', 'tsx', 'scripts/smoke-packaged-runtime.ts',",
          "      ...(invocation.unsigned ? ['--unsigned'] : []), ...(invocation.skipNotarization ? ['--skip-notarization'] : [])], targetEnv)",
        ].join('\n'),
        after: [
          "    if (process.env.DSH_SKIP_DESKTOP_PACKAGE_SMOKE !== '1') {",
          "      await execute(['exec', 'tsx', 'scripts/smoke-packaged-runtime.ts',",
          "        ...(invocation.unsigned ? ['--unsigned'] : []), ...(invocation.skipNotarization ? ['--skip-notarization'] : [])], targetEnv)",
          '    }',
        ].join('\n'),
      },
    ],
  },
  {
    file: 'apps/desktop/src/preload-app.ts',
    replacements: [
      {
        before: "contextBridge.exposeInMainWorld('dshDesktop', location.protocol === `${SCHEME}:` && location.hostname === 'app' && process.isMainFrame ? createProductApi() : { protocolVersion: 1 })",
        after: [
          '/** The page side of the self-hosted tab view layer (desktop/tabs-view/main.mjs). */',
          'interface TabViewNotifyPayload {',
          '  kind: "notify"',
          '  title: string',
          '  body?: string',
          '  icon?: string',
          '  tag?: string',
          '  requireInteraction?: boolean',
          '  silent?: boolean',
          '  data?: unknown',
          '}',
          'interface TabViewContextMenuParams { x: number; y: number; mediaType?: string; srcURL?: string }',
          'interface TabViewsBridge {',
          '  create(request: { tabId: string; url: string; notifyShim?: string; clipboardShim?: string }): Promise<{ ok: boolean; error?: string }>',
          '  setBounds(request: { tabId: string; bounds: { x: number; y: number; width: number; height: number } }): Promise<void>',
          '  show(tabId: string): Promise<void>',
          '  hide(tabId: string): Promise<void>',
          '  destroy(tabId: string): Promise<void>',
          '  focus(tabId: string): Promise<void>',
          '  execute(tabId: string, code: string): Promise<unknown>',
          '  onTitle(listener: (event: { tabId: string; title: string }) => void): () => void',
          '  onNotify(listener: (event: { tabId: string; payload: TabViewNotifyPayload }) => void): () => void',
          '  onContextMenu(listener: (event: { tabId: string; params: TabViewContextMenuParams; x: number; y: number }) => void): () => void',
          '}',
          '',
          '/**',
          ' * IPC bridge to the main-process tab view layer. The handlers belong to the',
          ' * main process module named by `DSH_TABS_VIEW_MODULE`; while that module is',
          ' * not loaded, every call rejects.',
          ' * @returns the tab view operations published on `window.dshDesktop`.',
          ' */',
          'function createTabViewsBridge(): TabViewsBridge {',
          '  return {',
          "    create: request => ipcRenderer.invoke('dsh-tabs:create', request) as Promise<{ ok: boolean; error?: string }>,",
          "    setBounds: request => ipcRenderer.invoke('dsh-tabs:setBounds', request) as Promise<void>,",
          "    show: tabId => ipcRenderer.invoke('dsh-tabs:show', tabId) as Promise<void>,",
          "    hide: tabId => ipcRenderer.invoke('dsh-tabs:hide', tabId) as Promise<void>,",
          "    destroy: tabId => ipcRenderer.invoke('dsh-tabs:destroy', tabId) as Promise<void>,",
          "    focus: tabId => ipcRenderer.invoke('dsh-tabs:focus', tabId) as Promise<void>,",
          "    execute: (tabId, code) => ipcRenderer.invoke('dsh-tabs:execute', { tabId, code }) as Promise<unknown>,",
          '    onTitle(listener) {',
          "      const handle = (_event: Electron.IpcRendererEvent, event: { tabId: string; title: string }): void => { listener(event) }",
          "      ipcRenderer.on('dsh-tabs:title', handle)",
          "      return () => { ipcRenderer.off('dsh-tabs:title', handle) }",
          '    },',
          '    onNotify(listener) {',
          "      const handle = (_event: Electron.IpcRendererEvent, event: { tabId: string; payload: TabViewNotifyPayload }): void => { listener(event) }",
          "      ipcRenderer.on('dsh-tabs:notify', handle)",
          "      return () => { ipcRenderer.off('dsh-tabs:notify', handle) }",
          '    },',
          '    onContextMenu(listener) {',
          "      const handle = (_event: Electron.IpcRendererEvent, event: { tabId: string; params: TabViewContextMenuParams; x: number; y: number }): void => { listener(event) }",
          "      ipcRenderer.on('dsh-tabs:context-menu', handle)",
          "      return () => { ipcRenderer.off('dsh-tabs:context-menu', handle) }",
          '    },',
          '  }',
          '}',
          '',
          "contextBridge.exposeInMainWorld('dshDesktop', location.protocol === `${SCHEME}:` && location.hostname === 'app' && process.isMainFrame ? { ...createProductApi(), tabViews: createTabViewsBridge() } : { protocolVersion: 1 })",
        ].join('\n'),
      },
    ],
  },
  {
    file: 'apps/desktop/src/keyboard.ts',
    replacements: [
      {
        before: '  attachGuest(window: BrowserWindow, guest: WebContents, name: DesktopBrowserLeaseId): () => void',
        after: [
          '  attachGuest(window: BrowserWindow, guest: WebContents, name: DesktopBrowserLeaseId): () => void',
          '  /**',
          '   * Intercept an approved main-process tab view\'s keys with the guest semantics.',
          '   *',
          '   * A `WebContentsView` has no embedding element, so the renderer cannot verify',
          '   * focus by element identity; matching application shortcuts are forwarded as',
          '   * main-frame keyboard input instead of `webview` input. Every other key reaches',
          '   * the view page unchanged.',
          '   * @param window - owning product window.',
          '   * @param guest - the tab view\'s web contents.',
          '   * @param name - tab id used as the guest identity.',
          '   * @returns idempotent listener disposer.',
          '   */',
          '  attachNativeGuest(window: BrowserWindow, guest: WebContents, name: string): () => void',
        ].join('\n'),
      },
      {
        before: '  function attachInput(window: BrowserWindow, contents: WebContents, guestName?: DesktopBrowserLeaseId): () => void {',
        after: '  function attachInput(window: BrowserWindow, contents: WebContents, guestName?: DesktopBrowserLeaseId, guestKind: \'webview\' | \'keyboard\' = \'webview\'): () => void {',
      },
      {
        before: "      window.webContents.send(DESKTOP_IPC.shortcutsInput, { kind: guestName === undefined ? main ? 'keyboard' : 'iframe' : 'webview',",
        after: "      window.webContents.send(DESKTOP_IPC.shortcutsInput, { kind: guestName === undefined ? main ? 'keyboard' : 'iframe' : guestKind,",
      },
      {
        before: '    attachGuest: attachInput,',
        after: [
          '    attachGuest: attachInput,',
          "    attachNativeGuest: (window, guest, name) => attachInput(window, guest, name as DesktopBrowserLeaseId, 'keyboard'),",
        ].join('\n'),
      },
    ],
  },
  {
    file: 'apps/desktop/src/main.ts',
    replacements: [
      {
        before: "import { fileURLToPath } from 'node:url'",
        after: "import { fileURLToPath, pathToFileURL } from 'node:url'",
      },
      {
        before: '    mainWindow = window',
        after: [
          '    mainWindow = window',
          '',
          '    // Self-hosted tab views: the DSH_TABS_VIEW_MODULE override, else the copy landed under resources/.',
          "    const tabsViewModule = process.env.DSH_TABS_VIEW_MODULE ?? join(process.resourcesPath, 'dsh-gui-tabs', 'main.mjs')",
          "    const tabsViewSpecifier = tabsViewModule.startsWith('file:') ? tabsViewModule : pathToFileURL(tabsViewModule).href",
          '    void import(tabsViewSpecifier)',
          '      .then((module: { installTabsViews?: (window: BrowserWindow, input: { attachNativeGuest(window: BrowserWindow, contents: Electron.WebContents, name: string): () => void }) => void }) => module.installTabsViews?.(window, shortcuts))',
          "      .catch((error: unknown) => { console.error('tabs view bootstrap failed', error) })",
        ].join('\n'),
      },
    ],
  },
  {
    file: 'packages/computer-use/app-cast/native/build.mjs',
    replacements: [
      {
        before: "    '/nologo', '/std:c++17', '/EHsc', '/MD', '/O2', '/utf-8', '/D_WIN32_WINNT=0x0A00',",
        after: [
          "    '/nologo', '/std:c++17', '/EHsc', '/MD', '/O2', '/utf-8', '/D_WIN32_WINNT=0x0A00',",
          "    '/D_SILENCE_EXPERIMENTAL_COROUTINE_DEPRECATION_WARNINGS',",
        ].join('\n'),
      },
    ],
  },
  {
    file: 'packages/client/modules/src/index.ts',
    replacements: [
      {
        before: "import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'",
        after: "import { existsSync, readFileSync, statSync } from 'node:fs'",
      },
      {
        before: "    return { status: 200, headers, ...(method === 'HEAD' ? {} : { body: createReadStream(file) }) }",
        after: "    // Electron 44's asar fs.createReadStream answers ENOENT for archived files; readFileSync reads the same entry.\n    return { status: 200, headers, ...(method === 'HEAD' ? {} : { body: Readable.from([readFileSync(file)]) }) }",
      },
    ],
  },
]

function step(name, fn) {
  console.log(`\n==> ${name}`)
  return fn()
}

/**
 * `git <args>` in `dir` with stdout and stderr written to files instead of
 * pipes. The dsh Windows sandbox rejects child processes that capture through
 * pipes, so the file form keeps the captured diagnostics available inside a
 * sandboxed session; `GIT_TERMINAL_PROMPT=0` turns a missing credential into a
 * failure instead of a prompt that never returns.
 * @param {string[]} args - git arguments.
 * @param {string} dir - repository or checkout to run in.
 * @returns {{ ok: boolean, status: number|null, stdout: string, stderr: string, error: Error|undefined }}
 */
function captureGit(args, dir) {
  return capture('git', ['-C', dir, ...args], { GIT_TERMINAL_PROMPT: '0' })
}

/**
 * Run a command with its stdout and stderr written to files instead of pipes.
 * The dsh Windows sandbox rejects child processes that capture through pipes, so
 * the file form keeps the captured diagnostics available inside a sandboxed
 * session (the same reason `scripts/staging.mjs` captures this way).
 * @param {string} command - executable to spawn.
 * @param {string[]} args - arguments, verbatim.
 * @param {NodeJS.ProcessEnv} [extraEnv] - environment overrides on top of `process.env`.
 * @returns {{ ok: boolean, status: number|null, stdout: string, stderr: string, error: Error|undefined }}
 */
function capture(command, args, extraEnv = {}) {
  const scratch = mkdtempSync(join(tmpdir(), 'dsh-gui-desktop-'))
  const outPath = join(scratch, 'stdout')
  const errPath = join(scratch, 'stderr')
  const outFd = openSync(outPath, 'w')
  const errFd = openSync(errPath, 'w')
  let result
  try {
    result = spawnSync(command, args, {
      cwd: ROOT,
      stdio: ['ignore', outFd, errFd],
      env: { ...process.env, ...extraEnv },
    })
  } finally {
    closeSync(outFd)
    closeSync(errFd)
  }
  const captured = {
    ok: result.status === 0 && result.error === undefined,
    status: result.status,
    stdout: readFileSync(outPath, 'utf8'),
    stderr: readFileSync(errPath, 'utf8'),
    error: result.error,
  }
  removeTree(scratch)
  return captured
}

/**
 * Block the current thread for `ms`. The desktop profile is polled
 * synchronously, and `Atomics.wait` is the only wait Node allows on the main
 * thread without turning the whole build chain into promises.
 * @param {number} ms - milliseconds to wait.
 */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** `git <args>` in `dir`, failing with `what` when the command does not succeed. */
function gitOrThrow(args, dir, what) {
  const result = captureGit(args, dir)
  if (!result.ok) {
    const detail = result.error?.message ?? (result.stderr.trim() || `exit ${result.status}`)
    throw new Error(`${what} failed: ${detail}`)
  }
  return result.stdout.trim()
}

/**
 * The commit the desktop checkout must hold: the pinned submodule revision.
 *
 * A submodule checkout on a branch keeps a symbolic HEAD, which
 * `submoduleRevision` refuses; asking git resolves that case the same way the
 * checkout content does.
 * @returns {string} 40-character commit hash.
 */
function pinnedRevision() {
  const pinned = submoduleRevision(ROOT)
  if (pinned !== null) return pinned
  return gitOrThrow(['rev-parse', 'HEAD'], HARNESS, `git rev-parse HEAD in ${HARNESS}`)
}

/**
 * Apply {@link SOURCE_PATCHES} to the source checkout.
 *
 * A patch with `env` set applies only while that environment variable is
 * non-empty, so an operator escape hatch stays opt-in and the default build
 * keeps the upstream step it guards.
 *
 * @throws when an anchor is missing or matches more than once, which means the
 *   upstream file changed and the patch needs a review.
 */
function applySourcePatches() {
  for (const patch of SOURCE_PATCHES) {
    if (patch.env !== undefined && (process.env[patch.env] ?? '') === '') continue
    const file = join(SOURCE, patch.file)
    let text = readFileSync(file, 'utf8')
    for (const { before, after } of patch.replacements) {
      const occurrences = text.split(before).length - 1
      if (occurrences !== 1) {
        throw new Error(
          `desktop source patch: ${JSON.stringify(before)} must occur exactly once in ${file}, found ${occurrences}`,
        )
      }
      text = text.replace(before, after)
    }
    writeFileSync(file, text)
    console.log(`patched for the build: ${patch.file}`)
  }
}

/**
 * Revert {@link SOURCE_PATCHES}, so the next source sync's dirty check passes.
 *
 * Every target is checked out, including a patch that was skipped this run:
 * reverting an already clean file is a no-op.
 */
function revertSourcePatches() {
  const files = SOURCE_PATCHES.map((patch) => patch.file)
  const result = captureGit(['checkout', '--', ...files], SOURCE)
  if (!result.ok) {
    throw new Error(
      `could not revert the desktop source patches: ${result.stderr.trim() || `exit ${result.status}`}`,
    )
  }
  console.log(`reverted ${files.length} patched source file(s)`)
}

/**
 * Replace the source checkout with a fresh one at `revision`.
 *
 * `--no-checkout` plus a detached checkout mirrors the submodule pointer rather
 * than the clone's default branch, and `--local` hardlinks the pinned
 * submodule's objects, so creating the workspace costs no network transfer.
 * @param {string} revision - commit to check out.
 */
function cloneSource(revision) {
  removeTree(SOURCE)
  mkdirSync(DESKTOP_ROOT, { recursive: true })
  run('git', ['clone', '--local', '--no-checkout', HARNESS, SOURCE], { cwd: DESKTOP_ROOT })
  run('git', ['-C', SOURCE, 'checkout', '--detach', revision])
}

/**
 * Bring `<runtime-root>/.desktop/source` onto the pinned submodule revision.
 * @param {{ forceSource?: boolean }} options - `forceSource` deletes the checkout first.
 * @returns {string} the revision the checkout holds.
 */
function syncSource(options) {
  const revision = pinnedRevision()
  step('Sync the desktop source workspace', () => {
    if (options.forceSource && existsSync(SOURCE)) {
      console.log(`removing the existing checkout (--force-source): ${SOURCE}`)
      removeTree(SOURCE)
    }
    if (!existsSync(SOURCE)) {
      console.log(`cloning the pinned submodule into ${SOURCE}`)
      cloneSource(revision)
    } else if (!existsSync(join(SOURCE, '.git'))) {
      // An interrupted clone leaves a directory without a gitdir; the path
      // belongs to this chain, so replacing it is the only way forward.
      console.log(`${SOURCE} is not a git checkout — replacing it`)
      cloneSource(revision)
    } else {
      const dirty = gitOrThrow(['status', '--porcelain'], SOURCE, `git status in ${SOURCE}`)
      if (dirty !== '') {
        // A build interrupted between apply and revert leaves exactly the patched
        // files dirty; restore those instead of refusing the whole chain. Any
        // other change is the caller's and still aborts.
        const lines = dirty.split('\n').filter((line) => line !== '')
        const patched = new Set(SOURCE_PATCHES.map((patch) => patch.file))
        // `gitOrThrow` trims the captured output, which also drops the leading
        // space of the first porcelain line (` M path` -> `M path`). Reading the
        // path from column 2 covers both spellings; column 3 misses the first
        // line, so an interrupted build looked like a foreign edit.
        if (!lines.every((line) => patched.has(line.slice(2).trim()))) {
          throw new Error(
            `${SOURCE} has uncommitted changes; commit or discard them, or re-run with --force-source:\n${dirty}`,
          )
        }
        console.log(`reverting ${lines.length} patched file(s) left by an interrupted build`)
        revertSourcePatches()
      }
      const head = gitOrThrow(['rev-parse', 'HEAD'], SOURCE, `git rev-parse HEAD in ${SOURCE}`)
      if (head === revision) {
        console.log(`already at ${revision}`)
      } else {
        console.log(`moving ${head} -> ${revision}`)
        run('git', ['-C', SOURCE, 'fetch', '--prune', HARNESS])
        run('git', ['-C', SOURCE, 'checkout', '--detach', revision])
      }
    }
    const checkedOut = gitOrThrow(['rev-parse', 'HEAD'], SOURCE, `git rev-parse HEAD in ${SOURCE}`)
    if (checkedOut !== revision) {
      throw new Error(`expected ${revision} in ${SOURCE}, found ${checkedOut}`)
    }
    writeFileSync(
      SOURCE_REVISION_FILE,
      `${JSON.stringify({
        revision,
        version: submoduleVersion(ROOT),
        syncedAt: new Date().toISOString(),
      }, null, 2)}\n`,
    )
    console.log(`source revision: ${revision}`)
  })
  return revision
}

/**
 * Records the source revision the installed dependency tree belongs to.
 *
 * `.modules.yaml` alone cannot tell whether a tree matches the current checkout:
 * a submodule bump moves `SOURCE` onto a commit whose lockfile adds packages
 * while a tree installed for the previous commit still looks complete, and the
 * mismatch surfaces later as TypeScript "cannot find module" errors rather than
 * as a package-manager failure. The marker ties the tree to one revision, and a
 * missing or unreadable marker fails towards reinstalling.
 */
const INSTALL_MARKER = join(SOURCE, 'node_modules', '.dsh-desktop-install.json')

/**
 * Whether the source checkout holds a completed dependency install for
 * `revision`. `.modules.yaml` is written only after pnpm links every package, a
 * non-empty `.pnpm` proves the store links exist rather than an empty directory
 * left by an aborted install, and the marker proves the tree belongs to this
 * exact revision.
 * @param {string} revision - revision the tree must have been installed for.
 * @returns {boolean}
 */
function dependenciesInstalled(revision) {
  if (!existsSync(join(SOURCE, 'node_modules', '.modules.yaml'))) return false
  if (readJsonFile(INSTALL_MARKER)?.revision !== revision) return false
  try {
    return readdirSync(join(SOURCE, 'node_modules', '.pnpm'), { withFileTypes: true }).length > 0
  } catch {
    return false
  }
}

/**
 * Install the source checkout's dependencies with the pinned pnpm.
 * @param {{ forceInstall?: boolean }} options - `forceInstall` skips the current-install check.
 * @param {string} revision - revision the successful install is recorded against.
 */
function installSourceDependencies(options, revision) {
  step('Install desktop source dependencies (repo-local store)', () => {
    if (!options.forceInstall && dependenciesInstalled(revision)) {
      console.log('node_modules is complete — skipping (--force-install reinstalls)')
      return
    }
    // --frozen-lockfile is required: the checkout mirrors the pinned submodule,
    // whose lockfile is version-controlled, so an install must never rewrite it.
    // CI=true keeps the install non-interactive (this CLI spawns without a TTY)
    // and skips the harness's dev-only git-hook postinstall.
    pnpm(['install', '--frozen-lockfile'], { cwd: SOURCE, env: { CI: 'true' } })
    // Record the revision only after pnpm succeeded, so a failed install never
    // claims the tree it did not produce.
    writeFileSync(INSTALL_MARKER, `${JSON.stringify({ revision, installedAt: new Date().toISOString() }, null, 2)}\n`)
  })
}

/**
 * Ensure `apps/desktop/.env.windows` with the minimum an unsigned local build
 * needs.
 *
 * The packaging chain strips ambient `DSH_DESKTOP_*` variables and reads this
 * file instead, so every required value has to live here. The `test` deployment
 * (the default) requires a mandatory-update origin and a non-empty
 * `allowedAuthOrigins` list; the file itself is git-ignored inside the checkout.
 */
function writePackageEnvironment() {
  step('Ensure the desktop package environment', () => {
    if (existsSync(PACKAGE_ENV_FILE)) {
      console.log(`already present: ${PACKAGE_ENV_FILE}`)
      return
    }
    const origin = 'https://desktop-updates.example.com'
    const body = [
      '# Generated by dsh-gui for an unsigned local build; apps/desktop/.env.windows is git-ignored.',
      'DSH_DESKTOP_APP_ID=com.deepseek.dsh.desktop.local',
      'DSH_DESKTOP_AUTO_UPDATE_ENV=test',
      `DSH_DESKTOP_MANDATORY_UPDATE_TEST_ORIGIN=${origin}`,
      `DSH_DESKTOP_MANDATORY_UPDATE_CONFIG='{"allowedAuthOrigins":["${origin}"]}'`,
      '',
    ].join('\n')
    writeFileSync(PACKAGE_ENV_FILE, body)
    console.log(`wrote ${PACKAGE_ENV_FILE}`)
  })
}

/**
 * Read one npm config value from an `.npmrc`.
 *
 * Only `key=value` lines are honored, with the whitespace, surrounding quotes and
 * inline comments npm tolerates stripped; keys match case-insensitively. A
 * missing or unreadable file yields undefined.
 * @param {string} file - `.npmrc` path.
 * @param {string} key - config key to look up.
 * @returns {string | undefined} Trimmed value, or undefined when unset.
 */
function readNpmrcValue(file, key) {
  let content
  try {
    content = readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
  for (const line of content.split(/\r?\n/u)) {
    const match = /^\s*([^#;\s][^=]*?)\s*=\s*(.*?)\s*(?:[#;].*)?$/u.exec(line)
    if (match === null || match[1].toLowerCase() !== key) continue
    return match[2].replace(/^"(.*)"$/u, '$1').replace(/^'(.*)'$/u, '$1').trim()
  }
  return undefined
}

/**
 * Resolve the npm registry the caller configured.
 *
 * `npm run` exports the resolved npm config to the script as `npm_config_registry`,
 * covering `.npmrc`, environment and `--registry`; the config files are read too
 * so a direct `node scripts/dsh-gui.mjs build-desktop` behaves the same.
 * @returns {string | undefined} Registry URL, or undefined when none is configured.
 */
function npmRegistry() {
  const fromEnvironment = process.env.npm_config_registry?.trim()
  if (fromEnvironment) return fromEnvironment
  for (const file of [join(ROOT, '.npmrc'), join(homedir(), '.npmrc')]) {
    const value = readNpmrcValue(file, 'registry')?.trim()
    if (value) return value
  }
  return undefined
}

/**
 * Recognise a registry that also republishes release assets.
 * @param {string | undefined} registry - Configured npm registry.
 * @returns {string | undefined} Registry origin serving `/-/binary/`, or undefined for an unrecognized registry.
 */
function registryMirrorOrigin(registry) {
  if (registry === undefined) return undefined
  let url
  try {
    url = new URL(registry)
  } catch {
    return undefined
  }
  return /(?:^|\.)(?:npmmirror\.com|npm\.taobao\.org)$/u.test(url.hostname) ? url.origin : undefined
}

/**
 * Derive a project's binary mirror from a registry that also mirrors release assets.
 *
 * npmmirror and its legacy taobao host publish the GitHub release assets these
 * tools download under `/-/binary/<project>/`; the host comes from the caller's
 * registry, so no mirror host is hardcoded here. An unrecognized registry yields
 * undefined, which leaves the tool on its official host.
 * @param {string | undefined} registry - Configured npm registry.
 * @param {string} project - Mirror directory name, for example `electron`.
 * @returns {string | undefined} Mirror base URL, or undefined for an unrecognized registry.
 */
function registryBinaryMirror(registry, project) {
  const origin = registryMirrorOrigin(registry)
  return origin === undefined ? undefined : new URL(`-/binary/${project}/`, `${origin}/`).toString()
}

/**
 * Resolve the release-asset mirror serving the primary-runtime lock's node and
 * python URLs.
 *
 * Precedence: `DSH_PRIMARY_RUNTIME_MIRROR`, the same key through npm config
 * (`dsh_primary_runtime_mirror`), then the `/-/binary/` tree of a registry that
 * republishes release assets. An empty value restores the official hosts.
 * @returns {string | undefined} Mirror tree base, or undefined for the official hosts.
 */
function primaryRuntimeMirror() {
  const configured = process.env.DSH_PRIMARY_RUNTIME_MIRROR ?? process.env.npm_config_dsh_primary_runtime_mirror
  if (configured !== undefined) return configured.trim()
  const origin = registryMirrorOrigin(npmRegistry())
  return origin === undefined ? undefined : new URL('/-/binary/', `${origin}/`).toString()
}

/**
 * Resolve the PyPI file mirror for the lock's `files.pythonhosted.org` wheels.
 *
 * A registry mirror does not serve PyPI files, so this one has no derivation:
 * only `DSH_PRIMARY_RUNTIME_PYPI_MIRROR` (or the `dsh_primary_runtime_pypi_mirror`
 * npm config key) enables it, and the wheels keep their official URL otherwise.
 * @returns {string | undefined} PyPI file mirror base, or undefined for official PyPI.
 */
function primaryRuntimePypiMirror() {
  const configured = process.env.DSH_PRIMARY_RUNTIME_PYPI_MIRROR ?? process.env.npm_config_dsh_primary_runtime_pypi_mirror
  return configured === undefined ? undefined : configured.trim()
}

/**
 * Resolve the download mirror for one archived toolset.
 *
 * Precedence: the tool's own environment variable, the same key through npm
 * config (`electron_mirror` / `electron_builder_binaries_mirror`), then a mirror
 * derived from the configured registry. A caller value always wins, including an
 * empty one, which restores the official host.
 * @param {{ environmentVariable: string, configKey: string, project: string }} source - Toolset identity.
 * @returns {string | undefined} Mirror base URL, or undefined for the official host.
 */
function downloadMirror(source) {
  const configured = process.env[source.environmentVariable] ?? process.env[`npm_config_${source.configKey}`]
  if (configured !== undefined) return configured
  return registryBinaryMirror(npmRegistry(), source.project)
}

/**
 * Merge one toolset's resolved mirror into a child environment.
 * @param {{ environmentVariable: string, configKey: string, project: string }} source - Toolset identity.
 * @returns {Record<string, string>} Mirror override, or an empty object for the official host.
 */
function downloadMirrorEnv(source) {
  const mirror = downloadMirror(source)
  return mirror === undefined ? {} : { [source.environmentVariable]: mirror }
}

/**
 * Name the download source a step is about to use, for the build log.
 * @param {{ environmentVariable: string, configKey: string, project: string }} source - Toolset identity.
 * @returns {string} Mirror URL, or the official-host placeholder.
 */
function downloadSourceLabel(source) {
  return downloadMirror(source) || 'official GitHub releases'
}

/**
 * Download the Electron binary when the install did not.
 *
 * The workspace's `allowBuilds` does not list `electron`, so its postinstall
 * never runs and the archive is fetched explicitly. `electron_config_cache`
 * keeps the download under the runtime root; the mirror is resolved from the
 * caller's environment, npm config and registry (see `downloadMirror`).
 */
function ensureElectron() {
  const electronDir = join(SOURCE, 'apps', 'desktop', 'node_modules', 'electron')
  step('Ensure the Electron binary', () => {
    if (existsSync(join(electronDir, 'dist', 'electron.exe'))) {
      console.log('electron.exe is already installed')
      return
    }
    if (!existsSync(join(electronDir, 'install.js'))) {
      throw new Error(`${electronDir} has no install.js — run the dependency step first`)
    }
    console.log(`electron source: ${downloadSourceLabel(DOWNLOAD_SOURCES.electron)}`)
    run('node', ['install.js'], {
      cwd: electronDir,
      env: { electron_config_cache: ELECTRON_CACHE, ...downloadMirrorEnv(DOWNLOAD_SOURCES.electron) },
    })
  })
}

/**
 * Prefetch the packaging chain's locked primary-runtime assets.
 *
 * `prepare:primary-runtime` fetches the packaged Node, Python and wheel set once
 * per SHA-256 and reuses whatever already sits in `.desktop-build/downloads`, but
 * it retries nothing, has no mirror switch and falls back nowhere: one lost
 * connection to nodejs.org or to the `python-build-standalone` GitHub release
 * aborts the packaging run. `scripts/primary-runtime-downloads.mjs` reads the same
 * lock and writes the verified bytes under the same keys, so the packaging stage
 * becomes a cache read. Assets a registry mirror republishes come from there
 * first; an empty `DSH_PRIMARY_RUNTIME_MIRROR` restores the official hosts.
 */
function prefetchPrimaryRuntime() {
  step('Prefetch the primary-runtime locked assets', () => {
    const mirror = primaryRuntimeMirror()
    const pypiMirror = primaryRuntimePypiMirror()
    console.log(`primary runtime source: ${mirror || 'official nodejs.org and python-build-standalone hosts'}`)
    if (pypiMirror) console.log(`pypi file source: ${pypiMirror}`)
    const args = [join(ROOT, 'scripts', 'primary-runtime-downloads.mjs'), '--source', SOURCE, '--target', 'win-x64']
    if (mirror) args.push('--mirror', mirror)
    if (pypiMirror) args.push('--pypi-mirror', pypiMirror)
    run('node', args)
  })
}

/**
 * Remove the source checkout's build output before building it.
 *
 * `.desktop/source` is reused across revisions while `build:official` rebuilds
 * on every run, so the outputs of the previous revision must not survive into
 * the next build: a detached checkout leaves the ignored `lib/` and
 * `node_modules` of every package the new revision deleted or relocated, and
 * the workspace globs (`vendor/<name>`, `packages/<group>/<name>`) match
 * directories rather than manifests, so the stale `lib/types/index.js` of such
 * a directory is still built as a workspace member — importing a removed
 * export fails the host build. The repository's own cleaner derives the live
 * outputs from the project-reference graph, removes those residue directories,
 * and refuses to delete a directory whose content goes beyond known residue.
 *
 * The revision that moved the Computer Use packages from `packages/experimental/`
 * to `packages/computer-use/` leaves their old directories without a manifest.
 * Generated native output (`native/bin`, `native/.build`, `native/cua-helper.json`)
 * is unknown to the cleaner, which then refuses to delete anything; those build
 * artifacts are removed from the retired directories first so `pnpm run clean`
 * can retire the remaining `lib` / `node_modules` of the manifest-less package
 * directories as usual. Only directories without a `package.json` are touched.
 */
function retireMovedCuaNativeOutputs() {
  const names = ['app-cast', 'cua-animations', 'cua-macos', 'cua-windows']
  let removed = 0
  for (const name of names) {
    const dir = join(SOURCE, 'packages', 'experimental', name)
    if (!existsSync(dir) || existsSync(join(dir, 'package.json'))) continue
    for (const artifact of ['native/bin', 'native/.build', 'native/cua-helper.json']) {
      const path = join(dir, artifact)
      if (!existsSync(path)) continue
      removeTree(path)
      removed += 1
    }
    const native = join(dir, 'native')
    if (existsSync(native) && readdirSync(native).length === 0) {
      removeTree(native)
      removed += 1
    }
  }
  if (removed > 0) console.log(`  cleaned ${removed} stale native artifact path(s) of moved CUA packages`)
}

function cleanSource() {
  step('Clean the desktop source build outputs', () => {
    retireMovedCuaNativeOutputs()
    // The same non-interactive environment as buildOfficial below.
    pnpm(['run', 'clean'], { cwd: SOURCE, env: { CI: 'true', pnpm_config_verify_deps_before_run: 'warn' } })
  })
}

/** Compile the harness, the web bundle and the desktop app in one pass. */
function buildOfficial() {
  step('Build the harness and the desktop app (build:official)', () => {
    // The pre-run dependency check spawns a nested pnpm install when it judges
    // node_modules stale; without a TTY that install aborts with
    // ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY, so it warns instead.
    pnpm(['run', 'build:official'], { cwd: SOURCE, env: { pnpm_config_verify_deps_before_run: 'warn' } })
  })
}

/**
 * Package the desktop app into an unpacked win-x64 directory.
 *
 * The packaged `prepare-package-set.ts` hands absolute Windows paths to `tar`,
 * which GNU tar reads as `host:path` and fails on. Prepending `%SystemRoot%
 * \System32` makes the Windows bundled bsdtar win over a Git-installed GNU tar;
 * both the toolchain probe and the real call then use the same implementation.
 *
 * This step goes through `run` and the pinned pnpm entry instead of `pnpm()`
 * because `pnpmEnv` pins PATH itself and would drop that prefix. `ELECTRON_BUILDER_CACHE`
 * keeps electron-builder's toolset under the runtime root, `DSH_HOME` is
 * unset explicitly: the step needs no harness home, and `run` merges
 * `process.env`, so the inherited value has to be overridden with `undefined`
 * rather than deleted. Electron and electron-builder both download inside the
 * packaging chain, so their resolved mirrors are merged into that child
 * environment as well.
 */
function packageDesktop() {
  step('Package the desktop app (win x64, unsigned, unpacked)', () => {
    const entry = pnpmEntry()
    if (entry === null) throw new Error('pnpm is not bootstrapped yet — run "npm run setup" once.')
    const system32 = join(process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows', 'System32')
    const env = {
      PATH: `${system32}${delimiter}${pinnedPath()}`,
      pnpm_config_store_dir: STORE,
      ELECTRON_BUILDER_CACHE: BUILDER_CACHE,
      // The pre-run dependency check would abort without a TTY; see buildOfficial.
      pnpm_config_verify_deps_before_run: 'warn',
      DSH_HOME: undefined,
      ...downloadMirrorEnv(DOWNLOAD_SOURCES.electron),
      ...downloadMirrorEnv(DOWNLOAD_SOURCES.builder),
    }
    console.log(`electron source: ${downloadSourceLabel(DOWNLOAD_SOURCES.electron)}`)
    console.log(`electron-builder toolset source: ${downloadSourceLabel(DOWNLOAD_SOURCES.builder)}`)
    run('node', [entry, 'run', 'package:desktop:win:x64:unsigned', '--', '--dir'], { cwd: SOURCE, env })
  })
}

/** File count and byte total of a directory tree. */
function directoryStats(dir) {
  let files = 0
  let bytes = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      const nested = directoryStats(path)
      files += nested.files
      bytes += nested.bytes
    } else if (entry.isFile()) {
      files += 1
      bytes += statSync(path).size
    }
  }
  return { files, bytes }
}

/** Human-readable byte count for the build summary. */
function formatBytes(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${bytes} bytes`
}

/** Copy the unpacked app to the runtime root, replacing the previous landing. */
function landUnpacked() {
  return step('Land the unpacked app at the runtime root', () => {
    const sourceExe = join(UNPACKED, APP_EXE)
    if (!existsSync(sourceExe)) {
      throw new Error(`the packaging step did not produce ${sourceExe}`)
    }
    removeTree(LANDING)
    cpSync(UNPACKED, LANDING, { recursive: true })
    const stats = directoryStats(LANDING)
    const exe = join(LANDING, APP_EXE)
    console.log(`${LANDING}: ${stats.files} files, ${formatBytes(stats.bytes)}`)
    return { exe, ...stats, exeBytes: statSync(exe).size }
  })
}

/**
 * Copy the tab view module into the landed app, under `resources/dsh-gui-tabs`.
 *
 * The patched main process imports the module after `createMainWindow()`; a
 * landed copy is what lets a direct launch of `DeepSeek Harness.exe` (without
 * `npm run desktop` or the shortcut shim) register the `dsh-tabs:*` handlers.
 * The module imports only `node:fs`, `node:crypto` and `electron`, so the copy is
 * the whole deployment. `main.json` records the digest, which pairs with the
 * source file in the checkout.
 * @returns {{ module: string, moduleSha256: string }} the landed path and digest.
 */
function landTabsViewModule() {
  return step('Land the tab view module inside the app package', () => {
    if (!existsSync(TABS_VIEW_MODULE)) {
      throw new Error(`the tab view module is missing from the checkout: ${TABS_VIEW_MODULE}`)
    }
    const directory = join(LANDING, 'resources', TABS_VIEW_RESOURCE_DIR)
    const bytes = readFileSync(TABS_VIEW_MODULE)
    const moduleSha256 = createHash('sha256').update(bytes).digest('hex')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'main.mjs'), bytes)
    writeFileSync(
      join(directory, 'main.json'),
      `${JSON.stringify({ sha256: moduleSha256, bytes: bytes.byteLength, source: 'desktop/tabs-view/main.mjs' }, undefined, 2)}\n`,
    )
    const module = join(directory, 'main.mjs')
    console.log(`${module} (${bytes.byteLength} bytes, sha256 ${moduleSha256.slice(0, 12)}…)`)
    return { module, moduleSha256 }
  })
}

/**
 * Build the console-less launcher shim and place it at the runtime root.
 *
 * The crate is standalone and dependency-free, so this is seconds of cargo.
 * `CARGO_TARGET_DIR` keeps its target directory inside the desktop workspace
 * rather than `src-shim/target/`; cargo and its rustup overrides
 * resolve through the same helpers the Tauri entry exe uses.
 * @param {{ skipShim?: boolean }} options - `skipShim` leaves any existing shim untouched.
 * @returns {{ shim: string, shimBytes: number|null }} the landed path and its size,
 *   or a null size when the step was skipped.
 */
function buildShim(options) {
  return step('Build the desktop shortcut shim', () => {
    if (options.skipShim) {
      console.log(`skipped (--skip-shim): ${SHIM_EXE}`)
      return { shim: SHIM_EXE, shimBytes: null }
    }
    if (!existsSync(SHIM_MANIFEST)) {
      throw new Error(`shim manifest not found: ${SHIM_MANIFEST}`)
    }
    const cargoBinary = resolveCargo()
    run(cargoBinary ?? 'cargo', ['build', '--release', '--manifest-path', SHIM_MANIFEST], {
      env: { ...cargoToolchainEnv(cargoBinary), CARGO_TARGET_DIR: SHIM_TARGET },
    })
    const artifact = join(SHIM_TARGET, 'release', 'dsh-gui-desktop.exe')
    if (!existsSync(artifact)) {
      throw new Error(`cargo did not produce ${artifact}`)
    }
    try {
      copyFileSync(artifact, SHIM_EXE)
    } catch (error) {
      throw new Error(`could not copy ${artifact} to ${SHIM_EXE} (is the shim running? close it first): ${error.message}`)
    }
    const shimBytes = statSync(SHIM_EXE).size
    console.log(`${SHIM_EXE} (${formatBytes(shimBytes)})`)
    return { shim: SHIM_EXE, shimBytes }
  })
}

/**
 * Whether the process paths name this runtime root's landed desktop executable.
 * A verification worktree builds beside a running main checkout, so the image
 * name alone cannot say whether this profile is owned by a live instance.
 * @param {string} paths - newline-separated executable paths.
 * @param {string} [targetExe] - expected executable path.
 * @returns {boolean}
 */
export function desktopRunningAt(paths, targetExe = join(LANDING, APP_EXE)) {
  const expected = resolve(targetExe).toLowerCase()
  return paths
    .split(/\r?\n/u)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .some((entry) => resolve(entry).toLowerCase() === expected)
}

/**
 * Whether this runtime root's landed `DeepSeek Harness.exe` is running.
 * `tasklist` exits 0 with an informational line when nothing matches, so the
 * name in its output is the fast no-match answer. Its match is then resolved to
 * executable paths: another checkout's running instance does not own this
 * checkout's desktop profile. If the path query fails, err on the safe side and
 * report a running instance.
 * @returns {boolean}
 */
function desktopAppRunning() {
  const result = capture('tasklist', ['/FI', 'IMAGENAME eq DeepSeek Harness.exe', '/NH'])
  if (!result.ok || !/DeepSeek Harness\.exe/i.test(result.stdout)) return false
  const paths = capture('powershell.exe', [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='DeepSeek Harness.exe'\" | ForEach-Object { $_.ExecutablePath }",
  ])
  if (!paths.ok || paths.stdout.trim() === '') return true
  return desktopRunningAt(paths.stdout)
}

/**
 * Initialize the desktop profile when the desktop app has never run.
 *
 * The desktop profile is reserved: only the desktop app's own CLI may manage it,
 * and that CLI refuses an uninitialized profile ("Open DeepSeek Harness Desktop
 * once to initialize its profile, then fully quit it before running dsh plugin
 * --profile desktop"). `windowsHide` keeps the initialization start from
 * flashing a window on the user's desktop; the instance is killed with its whole
 * process tree afterwards, because the upstream README requires Desktop to be
 * closed for package operations. The caller checks that no instance is running
 * before this starts one.
 */
function ensureDesktopProfile() {
  if (existsSync(join(DESKTOP_PROFILE, 'package.json'))) {
    console.log(`desktop profile already initialized: ${DESKTOP_PROFILE}`)
    return
  }
  const exe = join(LANDING, APP_EXE)
  if (!existsSync(exe)) {
    throw new Error(`desktop app not found at ${exe} — run "npm run build:desktop" first`)
  }
  console.log(`initializing the desktop profile: starting ${exe} once`)
  const child = spawn(exe, [], {
    cwd: LANDING,
    env: { ...process.env, DSH_HOME: WEB_HOME },
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  if (child.pid === undefined) throw new Error(`could not start ${exe}`)
  child.unref()
  const deadline = Date.now() + PROFILE_INIT_TIMEOUT_MS
  const initialized = () =>
    existsSync(join(DESKTOP_PROFILE, 'package.json')) && existsSync(join(DESKTOP_PROFILE, 'cordis.patch.yml'))
  while (!initialized() && Date.now() < deadline) sleepSync(1000)
  // Give the app a moment to finish writing both files before the profile is
  // handed to the CLI.
  sleepSync(3000)
  const killed = capture('taskkill', ['/PID', String(child.pid), '/T', '/F'])
  // taskkill returns before the process tree has released the profile directory.
  sleepSync(2000)
  if (!initialized()) {
    const detail = [killed.stdout.trim(), killed.stderr.trim()].filter(Boolean).join('\n')
    throw new Error(
      `the desktop app did not initialize ${DESKTOP_PROFILE} within ${PROFILE_INIT_TIMEOUT_MS / 1000}s${detail === '' ? '' : `:\n${detail}`}`,
    )
  }
  console.log(`desktop profile initialized: ${DESKTOP_PROFILE}`)
}

/** Discover the per-plugin install scripts in the same order `npm run install` runs them. */
function pluginInstallScripts() {
  if (!existsSync(PLUGINS)) return []
  return readdirSync(PLUGINS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(PLUGINS, entry.name, 'install.mjs'))
    .filter((path) => existsSync(path))
    .sort()
}

/** Read and parse a JSON file; null when it is missing or unparsable. */
function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/** The installed manifest of a profile dependency, or null. */
function installedManifest(name) {
  return readJsonFile(join(DESKTOP_PROFILE, 'node_modules', ...name.split('/'), 'package.json'))
}

/**
 * Dependencies that declare `dsh.bundle.patch` but are missing from
 * `dsh.profile.bundles`, with the spec that re-adds them.
 * @returns {{ name: string, spec: string }[]}
 */
function missingBundleEntries() {
  const profile = readJsonFile(join(DESKTOP_PROFILE, 'package.json'))
  const bundles = Array.isArray(profile?.dsh?.profile?.bundles) ? profile.dsh.profile.bundles : []
  const missing = []
  for (const [name, spec] of Object.entries(profile?.dependencies ?? {})) {
    if (bundles.includes(name)) continue
    if (installedManifest(name)?.dsh?.bundle?.patch === undefined) continue
    missing.push({ name, spec: /^(?:link|file):/.test(spec) ? spec : `${name}@${spec}` })
  }
  return missing
}

/**
 * Re-register dependencies that declare `dsh.bundle.patch` but never reached
 * `dsh.profile.bundles`.
 *
 * The desktop CLI reconciles the bundle list only while `dsh plugin add` changes
 * the dependency tree. An add that fails after pnpm already wrote the dependency
 * leaves the package in `dependencies` without its bundle entry, and every later
 * add of that same spec is a no-op — so the plugin never mounts. `remove` then
 * `add` forces the reconciliation.
 * @returns {number} how many bundle entries were re-registered.
 */
function reconcileDesktopBundles() {
  return step('Reconcile the desktop profile bundles', () => {
    const missing = missingBundleEntries()
    if (missing.length === 0) {
      console.log('every dsh.bundle.patch dependency is registered in dsh.profile.bundles')
      return 0
    }
    for (const entry of missing) {
      console.log(
        `re-registering ${entry.name} (${entry.spec}) — it declares dsh.bundle.patch but is missing from dsh.profile.bundles`,
      )
      try {
        run(DESKTOP_CLI, ['plugin', '--profile', 'desktop', 'remove', entry.name, '--config.minimumReleaseAge=0'], { env: { DSH_HOME: WEB_HOME } })
        run(DESKTOP_CLI, ['plugin', '--profile', 'desktop', 'add', entry.spec, '--config.minimumReleaseAge=0'], { env: { DSH_HOME: WEB_HOME } })
      } catch (error) {
        throw new Error(`could not re-register ${entry.name} (${entry.spec}): ${error.message}`)
      }
    }
    const still = missingBundleEntries()
    if (still.length > 0) {
      throw new Error(`dsh.profile.bundles still misses: ${still.map((entry) => entry.name).join(', ')}`)
    }
    console.log(`bundles reconciled: ${missing.length}`)
    return missing.length
  })
}

/**
 * Run every plugin install script again, against the desktop profile.
 *
 * The wrappers are profile-agnostic: `DSH_PLUGIN_PROFILE` selects the profile
 * directory and `DSH_PLUGIN_DSH_CLI` makes them drive the desktop app's own CLI,
 * which is the only carrier allowed to write that profile. The desktop profile
 * starts empty, so every plugin is installed from scratch on the first run and
 * takes the wrappers' fast path afterwards.
 * @param {{ skipPlugins?: boolean }} options - `skipPlugins` leaves the profile alone.
 * @returns {{ scripts: number, reconciled: number }} how many install scripts ran
 *   and how many bundle entries the closing reconcile re-registered.
 */
function installDesktopPlugins(options) {
  return step('Install the plugin set into the desktop profile', () => {
    if (!existsSync(LANDING)) {
      throw new Error(`desktop app not found at ${LANDING} — run "npm run build:desktop" first`)
    }
    if (options.skipPlugins) {
      console.log(`skipped (--skip-plugins): ${DESKTOP_PROFILE}`)
      return { scripts: 0, reconciled: 0 }
    }
    if (!existsSync(DESKTOP_CLI)) {
      throw new Error(`desktop CLI not found: ${DESKTOP_CLI} — run "npm run build:desktop" first`)
    }
    // The upstream README requires Desktop to be fully quit for package
    // operations, whatever the profile state is.
    if (desktopAppRunning()) {
      throw new Error(`a DeepSeek Harness instance is running — quit it before installing into ${DESKTOP_PROFILE}`)
    }
    ensureDesktopProfile()
    // The retired in-tree Auto review model override leaves a broken `link:`
    // dependency in profiles built by older revisions; pnpm stalls on that
    // missing target before the harness wrapper's cleanup gets a turn. Run the
    // legacy retirement first, with the same desktop profile and carrier.
    const legacyAutoReview = join(ROOT, 'plugins', 'harness', 'auto-review-legacy.mjs')
    if (existsSync(legacyAutoReview)) {
      console.log('--- legacy Auto review model override cleanup')
      run('node', [legacyAutoReview], {
        env: {
          DSH_HOME: WEB_HOME,
          DSH_PLUGIN_PROFILE: 'desktop',
          DSH_PLUGIN_DSH_CLI: DESKTOP_CLI,
          DSH_PLUGIN_MIN_AGE: '0',
        },
      })
    }
    // The desktop profile can hold the previous build's plugin family, whose
    // declared dsh range may not cover this build. The scan reports those
    // packages without removing them: startup disables and reports a row the
    // running release rejects, and only a version this build actively touches
    // has to satisfy the gate. The freshly built source tree supplies the
    // evaluator, so the report uses this build's rules rather than an older
    // repository runtime.
    const compatibilityModule = join(SOURCE, 'packages', 'boot', 'app-boot', 'lib', 'index.js')
    const runtimeVersion = submoduleVersion(ROOT)
    reportIncompatiblePlugins({
      dshHome: WEB_HOME,
      profile: 'desktop',
      ...(existsSync(compatibilityModule) ? { compatibilityModule } : {}),
      ...(runtimeVersion === null ? {} : { runtimeVersion }),
    })
    const scripts = pluginInstallScripts()
    if (scripts.length === 0) {
      console.log('no plugin install scripts under plugins/ — nothing to install')
      return { scripts: 0, reconciled: 0 }
    }
    for (const script of scripts) {
      console.log(`--- ${script}`)
      run('node', [script], {
        env: {
          DSH_HOME: WEB_HOME,
          DSH_PLUGIN_PROFILE: 'desktop',
          DSH_PLUGIN_DSH_CLI: DESKTOP_CLI,
          // The wrappers pin exact releases; a repaired profile can hold lock
          // entries pnpm's release-age verification rejects without an
          // interactive approval path (see scripts/plugin-install.mjs).
          DSH_PLUGIN_MIN_AGE: '0',
        },
      })
    }
    const reconciled = reconcileDesktopBundles()
    console.log(`installed ${scripts.length} plugin script(s) into ${DESKTOP_PROFILE}`)
    return { scripts: scripts.length, reconciled }
  })
}

/**
 * Build the quick-assistant overlay host and land it at the runtime root.
 *
 * The Tauri crate's second binary owns the global shortcut and the frameless
 * panel window; the plugin's host half starts it. A desktop build is the only
 * step that puts the plugin into the desktop profile, so it is also the step
 * that has to provide the binary — a fresh `build:desktop` on a machine without
 * the Tauri crate built yet compiles it here.
 * @param {{ skipShim?: boolean }} options - accepted for symmetry with the shim step.
 * @returns {{ quickAssistant: string, quickAssistantBytes: number|null }} the
 *   landed path and its size, or null bytes when the binary could not be built.
 */
function buildQuickAssistantHost(options = {}) {
  const source = join(SRC_TAURI, 'src', 'quick_assistant', 'main.rs')
  return step('Build the quick-assistant overlay host', () => {
    if (!existsSync(source)) {
      console.log(`skipped: ${source} is absent in this checkout`)
      return { quickAssistant: QUICK_ASSISTANT_EXE, quickAssistantBytes: null }
    }
    const resolvedCargo = resolveCargo()
    // resolveCargo returns null both when bare `cargo` is usable and when no
    // toolchain exists. Probe the bare command so an available Rust toolchain
    // builds the helper instead of being reported as missing.
    const cargoAvailable = resolvedCargo !== null
      || spawnSync('cargo', ['--version'], { stdio: 'ignore', shell: false }).status === 0
    if (!cargoAvailable) {
      console.warn(
        'cargo not found: the quick-assistant overlay host cannot be compiled here. '
        + 'Run "npm run build" on a machine with Rust, or the plugin will report a missing helper in its settings page.',
      )
      return { quickAssistant: QUICK_ASSISTANT_EXE, quickAssistantBytes: null }
    }
    const cargoBinary = resolvedCargo ?? 'cargo'
    const env = { ...process.env, ...cargoToolchainEnv(resolvedCargo) }
    run(cargoBinary, ['build', '--release', '--bin', QUICK_ASSISTANT_BIN], { cwd: SRC_TAURI, env })
    const artifact = join(SRC_TAURI, 'target', 'release', QUICK_ASSISTANT_FILE)
    if (!existsSync(artifact)) {
      throw new Error(`cargo did not produce ${artifact} (--skip-shim was ${options.skipShim === true ? 'set' : 'not set'})`)
    }
    try {
      copyFileSync(artifact, QUICK_ASSISTANT_EXE)
    } catch (error) {
      throw new Error(`could not copy ${artifact} to ${QUICK_ASSISTANT_EXE} (is the overlay host running? close it first): ${error.message}`)
    }
    const bytes = statSync(QUICK_ASSISTANT_EXE).size
    console.log(`${QUICK_ASSISTANT_EXE} (${formatBytes(bytes)})`)
    return { quickAssistant: QUICK_ASSISTANT_EXE, quickAssistantBytes: bytes }
  })
}

/**
 * Build the Electron desktop app from the pinned harness checkout and land the
 * unpacked result at `<runtime-root>/desktop`, plus the shortcut shim at
 * `<runtime-root>/dsh-gui-desktop.exe`, then install the plugin set into the
 * desktop profile under `<runtime-root>/.dsh/profiles/desktop`.
 * @param {{ forceSource?: boolean, forceInstall?: boolean, skipShim?: boolean,
 *   skipPlugins?: boolean, pluginsOnly?: boolean }} [options] -
 *   `forceSource` re-clones the source checkout, `forceInstall` reinstalls its
 *   dependencies, `skipShim` leaves the shim step out, `skipPlugins` leaves the
 *   desktop profile alone, `pluginsOnly` runs the plugin step against the
 *   already landed app and nothing else.
 * @returns {{ workspace: string, source: string, revision: string, version: string|null,
 *   output: string, exe: string, files: number, bytes: number, exeBytes: number,
 *   shim: string, shimBytes: number|null, quickAssistant: string,
 *   quickAssistantBytes: number|null, profile: string, pluginScripts: number,
 *   bundlesReconciled: number }}
 */
export function buildDesktop(options = {}) {
  if (options.pluginsOnly && options.skipPlugins) {
    throw new Error('--plugins-only conflicts with --skip-plugins')
  }
  if (options.pluginsOnly) {
    console.log('desktop plugins: reinstall the plugin set into the desktop profile (--plugins-only)')
    const plugins = installDesktopPlugins(options)
    const pluginsOnly = {
      workspace: DESKTOP_ROOT,
      source: SOURCE,
      revision: submoduleRevision(ROOT),
      version: submoduleVersion(ROOT),
      output: LANDING,
      exe: join(LANDING, APP_EXE),
      shim: SHIM_EXE,
      shimBytes: null,
      profile: DESKTOP_PROFILE,
      pluginScripts: plugins.scripts,
      bundlesReconciled: plugins.reconciled,
    }
    console.log('\ndesktop plugins complete:')
    console.log(`  output    : ${pluginsOnly.exe}`)
    console.log(`  plugins   : ${pluginsOnly.pluginScripts} script(s) -> ${pluginsOnly.profile}`)
    console.log(`  bundles   : ${pluginsOnly.bundlesReconciled} re-registered`)
    return pluginsOnly
  }
  console.log('desktop build: the pinned harness checkout is compiled under the runtime root; "npm run build" never runs this chain.')
  // Two packaging-chain smokes assert their way to the end and then never
  // return on this host (the runtime host they start does not settle), so the
  // build skips them by default and the launched app is the end-to-end check.
  // Setting either variable to an empty string runs that smoke again: the
  // guards in SOURCE_PATCHES only exist when the variable is non-empty.
  process.env.DSH_SKIP_DESKTOP_RUNTIME_SMOKE ??= '1'
  process.env.DSH_SKIP_DESKTOP_PACKAGE_SMOKE ??= '1'
  bootstrapPnpm()
  const revision = syncSource(options)
  installSourceDependencies(options, revision)
  writePackageEnvironment()
  ensureElectron()
  // The cleaner deletes `apps/desktop/.desktop-build` wholesale, downloads
  // included, so the locked primary-runtime assets have to be fetched after it:
  // fetched before, they are gone by the time `prepare:primary-runtime` looks
  // for them and that stage re-downloads everything without the retrying mirror
  // path this prefetch uses.
  cleanSource()
  prefetchPrimaryRuntime()
  // The packaging chain runs `build:official` again before it packages, so the
  // patch has to cover both steps; reverting in `finally` keeps the checkout
  // clean for the next sync whether the build succeeds or fails.
  applySourcePatches()
  try {
    buildOfficial()
    packageDesktop()
  } finally {
    revertSourcePatches()
  }
  const landed = landUnpacked()
  const tabsView = landTabsViewModule()
  const shim = buildShim(options)
  const quickAssistant = buildQuickAssistantHost(options)
  const plugins = installDesktopPlugins(options)
  const result = {
    workspace: DESKTOP_ROOT,
    source: SOURCE,
    revision,
    version: submoduleVersion(ROOT),
    output: LANDING,
    profile: DESKTOP_PROFILE,
    pluginScripts: plugins.scripts,
    bundlesReconciled: plugins.reconciled,
    ...landed,
    ...tabsView,
    ...shim,
    ...quickAssistant,
  }
  console.log('\ndesktop build complete:')
  console.log(`  workspace : ${result.workspace}`)
  console.log(`  source    : ${result.source} @ ${result.revision}${result.version === null ? '' : ` (${result.version})`}`)
  console.log(`  output    : ${result.output} (${result.files} files, ${formatBytes(result.bytes)})`)
  console.log(`  entry     : ${result.exe} (${formatBytes(result.exeBytes)})`)
  console.log(`  tabs view : ${result.module} (sha256 ${result.moduleSha256.slice(0, 12)}…)`)
  console.log(`  shim      : ${result.shim}${result.shimBytes === null ? ' (skipped)' : ` (${formatBytes(result.shimBytes)})`}`)
  console.log(`  overlay   : ${result.quickAssistant}${result.quickAssistantBytes === null ? ' (not built)' : ` (${formatBytes(result.quickAssistantBytes)})`}`)
  console.log(`  plugins   : ${result.pluginScripts} script(s) -> ${result.profile}${result.pluginScripts === 0 ? ' (skipped)' : ''}`)
  console.log(`  bundles   : ${result.bundlesReconciled} re-registered`)
  console.log('\nrun it with: npm run desktop')
  return result
}

/**
 * Environment the landed desktop app starts with.
 *
 * | Variable | Value | Why |
 * | --- | --- | --- |
 * | `DSH_HOME` | `<runtime root>/.dsh` | the app creates its own `profiles/desktop` beside the existing `profiles/web` instead of starting an unrelated home |
 * | `DSH_GUI_ROOT` | the repository | plugins that need the checkout (the desktop auto-update plugin runs `git` against it) read this instead of walking up from `cwd`, which for a landed app under the runtime root never reaches the repository |
 * | `DSH_TABS_VIEW_MODULE` | `<repository>/desktop/tabs-view/main.mjs` | dev override for the tab view layer: the main-process patch imports this module after `createMainWindow()`, ahead of the copy landed under the app's `resources/dsh-gui-tabs` |
 *
 * The variables a parent DSH runtime exports for its own host process are
 * dropped: they name the parent's installation, profile and session, and
 * `ELECTRON_RUN_AS_NODE` on its own makes Electron read every GUI switch as a
 * Node option (`bad option: --user-data-dir=…`, exit code 9).
 *
 * An explicit `DSH_TABS_VIEW_MODULE` wins over the default, and the variable is
 * left unset when the module is absent from the checkout: the landed copy under
 * the app's `resources` still serves a direct launch.
 * @param {NodeJS.ProcessEnv} [baseEnv] - the launcher's environment.
 * @returns {NodeJS.ProcessEnv} the environment for the app process.
 */
export function desktopAppEnvironment(baseEnv = process.env) {
  const env = { ...baseEnv }
  for (const name of INHERITED_HOST_VARIABLES) delete env[name]
  env.DSH_HOME = WEB_HOME
  env.DSH_GUI_ROOT = ROOT
  const overridden = (baseEnv.DSH_TABS_VIEW_MODULE ?? '').trim()
  if (overridden !== '') env.DSH_TABS_VIEW_MODULE = overridden
  else if (existsSync(TABS_VIEW_MODULE)) env.DSH_TABS_VIEW_MODULE = TABS_VIEW_MODULE
  else delete env.DSH_TABS_VIEW_MODULE
  return env
}

/**
 * Launch the landed desktop app detached, so the invoking terminal returns at
 * once and closing it never kills the app.
 */
export function runDesktop() {
  const exe = join(LANDING, APP_EXE)
  if (!existsSync(exe)) {
    throw new Error(`desktop app not found at ${exe} — run "npm run build:desktop" first`)
  }
  const env = desktopAppEnvironment()
  if (env.DSH_TABS_VIEW_MODULE === undefined && !existsSync(LANDED_TABS_VIEW_MODULE)) {
    console.warn(`tabs view layer missing: neither ${TABS_VIEW_MODULE} nor ${LANDED_TABS_VIEW_MODULE} exists — remote tabs fall back to the webview layer`)
  }
  const child = spawn(exe, [], {
    cwd: LANDING,
    env,
    detached: true,
    stdio: 'ignore',
    // Deliberately no `windowsHide`: on Windows Node spawns with
    // STARTF_USESHOWWINDOW + SW_HIDE, which hides every window the child shows,
    // including Electron's main window. `runApp()` keeps the option because the
    // Tauri shell creates its own window instead of inheriting the spawn state.
  })
  child.unref()
  console.log(`launched ${exe}`)
}
