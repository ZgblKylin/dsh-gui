/**
 * 自建 WebContentsView 标签层 PoC。
 *
 * 由主进程补丁在 `createMainWindow()` 之后动态 `import()`，把一个 WebContentsView
 * 挂到主窗口上，验证两件事：`persist:dsh-tabs-<sha256(tabId)>` 分区的 localStorage
 * 在进程重启后仍能读回；视图 bounds 跟随窗口 resize / 最大化 / 全屏切换。
 *
 * 只在 `DSH_TABS_VIEW_URL` 存在时启用。所有失败都写进标记文件并在主进程控制台
 * 报错，不向调用方抛出，避免拖垮主进程。
 *
 * `DSH_TABS_VIEW_QUIT_AFTER=1` 让探针在标记写完后自行退出（默认关闭，正常使用
 * 不受影响），因为分区落盘需要进程干净退出；壳的退出确认若挡下 `app.quit()`，
 * 看门狗再用 `app.exit(0)` 兜底。
 *
 * `DSH_TABS_VIEW_SHOW=1` 让主窗口在目标页加载完成后显示并聚焦，供实机截图取证
 * （默认关闭，正常使用不受影响；可与 `DSH_TABS_VIEW_QUIT_AFTER` 同时设置）。
 */
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { app, session, WebContentsView } from 'electron'

/** Windows 主窗口标题条高度，与 `apps/desktop/src/windows-layout.ts` 一致。 */
const WINDOWS_TITLEBAR_HEIGHT = 40
/** 允许网络访问的协议；其余协议只放行惰性协议（口径同 browser-guests.ts）。 */
const NETWORK_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:'])
/** 不产生网络请求的惰性协议。 */
const INERT_PROTOCOLS = new Set(['about:', 'data:', 'blob:'])
/** 需要跟随窗口变化重算 bounds 的事件。 */
const LAYOUT_EVENTS = ['resize', 'maximize', 'unmaximize', 'restore', 'show', 'enter-full-screen', 'leave-full-screen']
/** 标记写完后到 `app.quit()` 的延迟，先让显式 flush 落盘。 */
const QUIT_DELAY_MS = 1500
/** `app.quit()` 被壳的退出确认挡下时，兜底退出的等待时间。 */
const QUIT_WATCHDOG_MS = 15000
/** 已安装过视图的窗口，防止重复挂载。 */
const installed = new WeakSet()

/** 解析 origin，失败时返回 `unknown`。 */
function originOf(value) {
  return URL.canParse(value) ? new URL(value).origin : 'unknown'
}

/**
 * 从主窗口当前 URL 推出本机 Host。壳的主窗口加载 `dsh-app://app/`，不是 http(s)，
 * 因此本 PoC 通常拿不到端口；此时只保留协议与凭据限制，不做 Host 拦截。
 * @param {Electron.BrowserWindow} window 主窗口。
 * @returns {URL | undefined} 带端口的本机 Host。
 */
function applicationHost(window) {
  try {
    const current = window.webContents.getURL()
    if (!URL.canParse(current)) return undefined
    const url = new URL(current)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : undefined
  } catch {
    return undefined
  }
}

/** 与 browser-guests.ts:163-169 相同的本机 Host 判定。 */
function isApplicationHost(url, host) {
  return host !== undefined && url.port === host.port
    && (url.hostname === host.hostname || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
}

/** 导航白名单：http(s)、无凭据、且不是本机 Host。 */
function allowNavigation(value, host) {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  return ['http:', 'https:'].includes(url.protocol)
    && url.username === '' && url.password === ''
    && !isApplicationHost(url, host)
}

/**
 * 与 `browser-guests.ts:141-154` 等价的会话策略：拒绝全部权限与设备权限、拒绝
 * 显示媒体、禁止下载、只放行 http(s)/ws(s) 且禁止带凭据的 URL 与本机 Host。
 * @param {Electron.Session} browserSession 标签分区会话。
 * @param {() => URL | undefined} currentHost 延迟读取本机 Host。
 */
function installSessionPolicy(browserSession, currentHost) {
  browserSession.setPermissionRequestHandler((_contents, _permission, callback) => { callback(false) })
  browserSession.setPermissionCheckHandler(() => false)
  browserSession.setDevicePermissionHandler(() => false)
  browserSession.setDisplayMediaRequestHandler((_request, callback) => { callback({}) })
  browserSession.on('will-download', (event) => { event.preventDefault() })
  browserSession.webRequest.onBeforeRequest((details, callback) => {
    let url
    try {
      url = new URL(details.url)
    } catch {
      callback({ cancel: true })
      return
    }
    if (!NETWORK_PROTOCOLS.has(url.protocol)) {
      callback({ cancel: !INERT_PROTOCOLS.has(url.protocol) })
      return
    }
    callback({ cancel: url.username !== '' || url.password !== '' || isApplicationHost(url, currentHost()) })
  })
}

/**
 * 视图顶部让给系统标题条的像素。Windows 主窗口是 `titleBarStyle: 'hidden'` 加
 * `titleBarOverlay`，标题条覆盖在内容区上，默认让出 40px；`DSH_TABS_VIEW_TOP_INSET`
 * 可覆盖（0 表示铺满，用来观察差异）。全屏时系统标题条消失，由 layout 归零。
 */
function topInset() {
  const configured = process.env.DSH_TABS_VIEW_TOP_INSET
  if (configured !== undefined && configured !== '') {
    const value = Number(configured)
    if (Number.isFinite(value) && value >= 0) return Math.round(value)
  }
  return process.platform === 'win32' ? WINDOWS_TITLEBAR_HEIGHT : 0
}

/** 写标记文件（父目录不存在时创建）；写失败只报错，不抛出。 */
async function writeMarker(markerPath, payload) {
  if (markerPath === undefined || markerPath === '') return
  try {
    await mkdir(dirname(markerPath), { recursive: true })
    const record = { ...payload, time: new Date().toISOString() }
    await writeFile(markerPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  } catch (error) {
    console.error('tabs view: marker write failed', error)
  }
}

/** 读取 poc-count、加一后写回，并把 before/after 写进标记文件。 */
async function countPersisted(contents, report) {
  try {
    const origin = originOf(contents.getURL())
    const before = await contents.executeJavaScript("window.localStorage.getItem('poc-count')")
    const after = String(Number(before ?? 0) + 1)
    await contents.executeJavaScript(`window.localStorage.setItem('poc-count', ${JSON.stringify(after)})`)
    report({ origin, before: before ?? null, after })
  } catch (error) {
    report({ error: error instanceof Error ? error.message : String(error) })
  }
}

/**
 * 在主窗口上挂载一个持久分区的标签视图。
 *
 * 分区名沿用 `platform-view.ts:105-106` 的写法 `persist:dsh-tabs-<sha256(tabId)>`，
 * 十六进制串避免标签 id 中的冒号等字符进入分区名。生命周期对应
 * `platform-view.ts:82-104`：窗口关闭时移除视图并关闭 webContents。
 *
 * @param {Electron.BrowserWindow} window 已创建、尚未显示的主窗口。
 * @returns {void} 未配置 URL 时为空操作。
 */
export function installTabsViews(window) {
  try {
    const target = process.env.DSH_TABS_VIEW_URL
    if (target === undefined || target === '') return
    if (installed.has(window)) return
    installed.add(window)

    const tabId = process.env.DSH_TABS_VIEW_TAB_ID ?? 'poc'
    const partition = `persist:dsh-tabs-${createHash('sha256').update(tabId).digest('hex')}`
    const markerPath = process.env.DSH_TABS_VIEW_MARKER
    const targetOrigin = originOf(target)
    const quitAfterReport = process.env.DSH_TABS_VIEW_QUIT_AFTER === '1'
    const showWindow = process.env.DSH_TABS_VIEW_SHOW === '1'
    const base = { tabId, partition, origin: targetOrigin, before: null, after: null,
      electron: process.versions.electron, pid: process.pid }
    // 分区会话创建后才可用；退出开关在标记落盘后调用它。
    let quitAfterMarker = () => {}
    const report = (fields) => {
      const written = writeMarker(markerPath, { ...base, ...fields })
      if (quitAfterReport) void written.then(() => quitAfterMarker())
    }

    if (window.isDestroyed()) {
      report({ error: 'owner window is destroyed' })
      return
    }

    const browserSession = session.fromPartition(partition)
    installSessionPolicy(browserSession, () => applicationHost(window))

    // 探针退出：显式把 DOMStorage 写盘，再 app.quit() 走壳的关闭流程；壳的退出确认
    // 可能挡下 quit（探针环境无人点按钮），看门狗到时直接 app.exit(0)。
    quitAfterMarker = () => {
      try { browserSession.flushStorageData() } catch (error) { console.error('tabs view: flushStorageData failed', error) }
      setTimeout(() => {
        console.info('tabs view: quitting after marker')
        app.quit()
        setTimeout(() => {
          console.error('tabs view: quit watchdog fired; exiting')
          app.exit(0)
        }, QUIT_WATCHDOG_MS)
      }, QUIT_DELAY_MS)
    }

    const view = new WebContentsView({ webPreferences: {
      partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, devTools: true,
    } })
    const contents = view.webContents
    const inset = topInset()

    // getContentBounds() 返回屏幕坐标；子视图 bounds 相对窗口内容视图，所以只取宽高。
    const layout = () => {
      if (window.isDestroyed() || contents.isDestroyed()) return
      const { width, height } = window.getContentBounds()
      const top = window.isFullScreen() ? 0 : inset
      view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) })
    }
    // 实机取证：主窗口默认隐藏，目标页加载完成后才显示并聚焦，避免露出初始空白页。
    let revealed = false
    const revealWindow = () => {
      if (!showWindow || revealed || window.isDestroyed()) return
      revealed = true
      window.show()
      window.focus()
    }

    // 与 browser-guests.ts:120-128 一致：拒绝新窗口、子框架托管与登录挑战。
    const blockNavigation = (event, url) => {
      if (!allowNavigation(url, applicationHost(window))) event.preventDefault()
    }
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', blockNavigation)
    contents.on('will-redirect', blockNavigation)
    contents.on('will-frame-navigate', (event) => {
      if (event.isMainFrame) blockNavigation(event, event.url)
    })
    contents.on('will-attach-webview', (event) => { event.preventDefault() })
    contents.on('login', (event, _details, _authInfo, callback) => { event.preventDefault(); callback() })

    window.contentView.addChildView(view)
    layout()
    for (const event of LAYOUT_EVENTS) window.on(event, layout)

    let counted = false
    // 刚创建的视图可能先对初始空白文档触发 did-finish-load；只在目标 origin 上计数。
    contents.on('did-finish-load', () => {
      layout()
      if (counted || originOf(contents.getURL()) !== targetOrigin) return
      counted = true
      revealWindow()
      void countPersisted(contents, report)
    })
    window.once('closed', () => {
      try { if (!window.isDestroyed()) window.contentView.removeChildView(view) } catch (error) { console.error('tabs view: removeChildView failed', error) }
      try { contents.close() } catch (error) { console.error('tabs view: webContents.close failed', error) }
      try { browserSession.flushStorageData() } catch (error) { console.error('tabs view: flushStorageData failed', error) }
    })

    void contents.loadURL(target).catch((error) => {
      console.error('tabs view: loadURL failed', error)
      report({ origin: originOf(target), error: error instanceof Error ? error.message : String(error) })
    })
  } catch (error) {
    console.error('tabs view: install failed', error)
  }
}
