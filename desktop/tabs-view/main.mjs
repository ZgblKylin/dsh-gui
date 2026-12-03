/**
 * 自建 WebContentsView 标签层的桥接半。
 *
 * 由主进程补丁在 `createMainWindow()` 之后按 `DSH_TABS_VIEW_MODULE` 动态导入，把一个
 * `installTabsViews(window)` 调用交给本模块。主窗口的渲染页通过 preload 暴露的
 * `window.dshDesktop.tabViews` 调用这里的 `dsh-tabs:*` IPC 通道，每个标签一个视图，
 * 分区为 `persist:dsh-tabs-<sha256(tabId)>`，跨重启保留。
 *
 * 视图只由主进程创建：插件运行在沙箱渲染页，拿不到 `WebContentsView` 与 `session`。
 * 渲染页上报页面 CSS 像素的 bounds，主进程按页面缩放系数换算成窗口内容坐标后
 * `view.setBounds`。
 *
 * `DSH_TABS_VIEW_LOG` 非空时，关键事件追加为 JSON Lines 标记文件，供验证取证；正常
 * 运行不设置该变量。所有失败都只写控制台与标记文件，不向调用方抛出，避免拖垮主进程。
 *
 * 与 `poc.mjs` 的关系：`poc.mjs` 保留为单视图探针；本模块复用同一套分区命名、会话
 * 安全策略与导航拦截，按标签 id 管理多个视图。
 *
 * 可见性：Electron 44.11.5 的 `WebContentsView` 挂载后页面停在 `visibilityState =
 * hidden`，屏幕上只有视图背景色，重设 bounds、窗口显隐、重绘与重挂都不能让它显示。
 * 只有 `setBackgroundThrottling(false)` 的 true→false 跳变会触发内部 `WasShown`，
 * 因此 `showView()` 在挂载后关闭节流、`hideView()` 在摘除后恢复；代价是显示期间该
 * 视图的后台定时器不节流，隐藏期间已恢复节流。
 */
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { app, ipcMain, session, WebContentsView } from 'electron'

/** IPC 通道前缀；preload 侧使用同名通道。 */
const CHANNEL = 'dsh-tabs:'
/** 允许网络访问的协议；其余协议只放行惰性协议（口径同 browser-guests.ts）。 */
const NETWORK_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:'])
/** 不产生网络请求的惰性协议。 */
const INERT_PROTOCOLS = new Set(['about:', 'data:', 'blob:'])
/** 标签 id 长度上限；分区名只由它的 sha256 组成。 */
const MAX_TAB_ID_LENGTH = 256
/**
 * 挂载后推迟多少毫秒再做 true→false 跳变。
 * 同一 tick 内调用只会让渲染页变成 visible，合成器不会把新视图放上屏。
 */
const REVEAL_DELAY_MS = 50
/** 已安装视图的主窗口：webContents id → host。 */
const hosts = new Map()
/** 已配置安全策略的分区名，避免重复注册 `will-download` 监听。 */
const configuredPartitions = new Set()
/** IPC handler 只注册一次。 */
let handlersInstalled = false

/** 解析 origin，失败时返回 `unknown`。 */
function originOf(value) {
  return URL.canParse(value) ? new URL(value).origin : 'unknown'
}

/**
 * 从主窗口当前 URL 推出本机 Host。壳的主窗口加载 `dsh-app://app/`，不是 http(s)，
 * 因此通常拿不到端口；此时只保留协议与凭据限制，不做 Host 拦截。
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

/** 标签 id 对应的持久分区名。 */
function partitionOf(tabId) {
  return `persist:dsh-tabs-${createHash('sha256').update(tabId).digest('hex')}`
}

/**
 * 追加一条 JSON Lines 标记；`DSH_TABS_VIEW_LOG` 未设置时为空操作。
 * @param {Record<string, unknown>} record 事件字段。
 */
function note(record) {
  const target = process.env.DSH_TABS_VIEW_LOG
  if (target === undefined || target === '') return
  try {
    appendFileSync(target, `${JSON.stringify({ time: new Date().toISOString(), ...record })}\n`)
  } catch (error) {
    console.error('tabs view: marker write failed', error)
  }
}

/** @returns 错误对象的 message 或字符串形式。 */
function message(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 取得 IPC 事件所属窗口的 host。只接受该窗口的主框架，子框架与其它窗口一律拒绝。
 * @param {Electron.IpcMainInvokeEvent} event IPC 事件。
 * @returns {object} 该窗口的 host。
 */
function hostOf(event) {
  const host = hosts.get(event.sender.id)
  if (host === undefined) throw new Error('dsh-tabs: no view host for this window')
  const frame = event.senderFrame
  const mainFrame = event.sender.mainFrame
  if (frame !== null && frame !== undefined && frame !== mainFrame && frame.routingId !== mainFrame.routingId) {
    throw new Error('dsh-tabs: only the main frame may drive tab views')
  }
  return host
}

/**
 * 让刚挂载的视图真正上屏。
 *
 * 挂载后页面停在 `visibilityState = hidden` 是 Electron 44.11.5 的可见性传播缺陷，
 * 只有 `setBackgroundThrottling` 的 true→false 跳变会调用内部 `WasShown`。跳变必须
 * 发生在挂载后的下一帧：同一 tick 的跳变只会让渲染页变成 visible，合成器仍不会把
 * 新视图放上屏。因此先关闭一次节流让页面可见，再延迟 {@link REVEAL_DELAY_MS} 做一次
 * 新的 true→false 跳变。挂载前调用无效，重挂后要重新跳变；当前已是 false 时直接返回。
 *
 * @param {object} entry 视图条目。
 * @param {string} reason 触发来源，写入标记文件。
 */
function revealView(entry, reason) {
  if (entry.throttled === false) return
  const contents = entry.view.webContents
  if (contents.isDestroyed() || !entry.attached) return
  try {
    contents.setBackgroundThrottling(false)
    entry.throttled = false
    note({ event: 'reveal', tabId: entry.tabId, reason })
  } catch (error) {
    console.error('tabs view: setBackgroundThrottling(false) failed', error)
    return
  }
  scheduleRevealCommit(entry, reason)
}

/**
 * 在下一帧提交一次新的 true→false 跳变，让合成器真正显示挂载后的视图。
 *
 * 同一标签的重复提交合并为一个定时器；视图隐藏或销毁时由 `hideView` 清除。
 *
 * @param {object} entry 视图条目。
 * @param {string} reason 触发来源，写入标记文件。
 */
function scheduleRevealCommit(entry, reason) {
  if (entry.revealTimer !== undefined) clearTimeout(entry.revealTimer)
  entry.revealTimer = setTimeout(() => {
    entry.revealTimer = undefined
    if (!entry.attached) return
    const contents = entry.view.webContents
    if (contents.isDestroyed()) return
    try {
      contents.setBackgroundThrottling(true)
      contents.setBackgroundThrottling(false)
      entry.throttled = false
      note({ event: 'reveal-commit', tabId: entry.tabId, reason })
    } catch (error) {
      console.error('tabs view: reveal commit failed', error)
    }
  }, REVEAL_DELAY_MS)
}

/**
 * 把一个标签视图挂到窗口内容视图；已挂载时只重算 bounds。
 * @param {object} host 窗口 host。
 * @param {string} tabId 标签 id。
 */
function showView(host, tabId) {
  const entry = host.views.get(tabId)
  if (entry === undefined || host.window.isDestroyed() || entry.view.webContents.isDestroyed()) return
  if (!entry.attached) {
    try {
      host.window.contentView.addChildView(entry.view)
      entry.attached = true
    } catch (error) {
      console.error('tabs view: addChildView failed', error)
      return
    }
  }
  applyBounds(host, entry)
  revealView(entry, 'show')
  try {
    entry.view.webContents.focus()
  } catch (error) {
    console.error('tabs view: focus failed', error)
  }
}

/**
 * 从窗口内容视图移除标签视图，保留视图与 webContents 继续运行。
 * @param {object} host 窗口 host。
 * @param {string} tabId 标签 id。
 */
function hideView(host, tabId) {
  const entry = host.views.get(tabId)
  if (entry === undefined || !entry.attached) return
  entry.attached = false
  if (entry.revealTimer !== undefined) {
    clearTimeout(entry.revealTimer)
    entry.revealTimer = undefined
  }
  try {
    host.window.contentView.removeChildView(entry.view)
  } catch (error) {
    console.error('tabs view: removeChildView failed', error)
  }
  // 隐藏期间恢复节流，下次 show 再关闭，形成新的 true→false 跳变。
  try {
    if (!entry.view.webContents.isDestroyed()) {
      entry.view.webContents.setBackgroundThrottling(true)
      entry.throttled = true
    }
  } catch (error) {
    console.error('tabs view: setBackgroundThrottling(true) failed', error)
  }
}

/**
 * 按页面缩放系数把渲染页上报的 CSS 像素 bounds 换算成窗口内容坐标。
 * @param {object} host 窗口 host。
 * @param {object} entry 视图条目。
 */
function applyBounds(host, entry) {
  if (entry.bounds === undefined) return
  if (host.window.isDestroyed() || entry.view.webContents.isDestroyed()) return
  const zoom = host.owner.getZoomFactor()
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const { x, y, width, height } = entry.bounds
  try {
    entry.view.setBounds({
      x: Math.round(x * scale),
      y: Math.round(y * scale),
      width: Math.max(0, Math.round(width * scale)),
      height: Math.max(0, Math.round(height * scale)),
    })
  } catch (error) {
    console.error('tabs view: setBounds failed', error)
  }
}

/**
 * 销毁一个标签的视图：摘除、关闭 webContents、冲掉分区存储。
 * @param {object} host 窗口 host。
 * @param {string} tabId 标签 id。
 */
function destroyView(host, tabId) {
  const entry = host.views.get(tabId)
  if (entry === undefined) return
  host.views.delete(tabId)
  hideView(host, tabId)
  try {
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close()
  } catch (error) {
    console.error('tabs view: webContents.close failed', error)
  }
  try {
    entry.session.flushStorageData()
  } catch (error) {
    console.error('tabs view: flushStorageData failed', error)
  }
  note({ event: 'destroy', tabId, partition: entry.partition })
}

/**
 * 为一个标签创建视图并加载 URL；已有视图先销毁（刷新语义）。
 * @param {object} host 窗口 host。
 * @param {{ tabId: string, url: string }} request 创建请求。
 * @returns {Promise<{ ok: boolean, error?: string }>} 结果。
 */
async function createView(host, request) {
  const tabId = typeof request?.tabId === 'string' ? request.tabId : ''
  if (tabId === '' || tabId.length > MAX_TAB_ID_LENGTH) return { ok: false, error: 'invalid tabId' }
  const target = typeof request?.url === 'string' ? request.url : ''
  let parsed
  try {
    parsed = new URL(target)
  } catch {
    return { ok: false, error: 'invalid url' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: `unsupported protocol: ${parsed.protocol}` }
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, error: 'url credentials are not allowed' }
  }
  if (host.window.isDestroyed()) return { ok: false, error: 'owner window is destroyed' }

  destroyView(host, tabId)

  const partition = partitionOf(tabId)
  const browserSession = session.fromPartition(partition)
  if (!configuredPartitions.has(partition)) {
    configuredPartitions.add(partition)
    installSessionPolicy(browserSession, () => applicationHost(host.window))
  }

  const view = new WebContentsView({ webPreferences: {
    partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, devTools: true,
  } })
  const contents = view.webContents
  const entry = {
    view,
    session: browserSession,
    partition,
    attached: false,
    bounds: undefined,
    tabId,
    throttled: true,
    fallbackRevealDone: false,
    revealTimer: undefined,
  }
  host.views.set(tabId, entry)

  // 与 browser-guests.ts:120-128 一致：拒绝新窗口、子框架托管与登录挑战。
  const blockNavigation = (event, url) => {
    if (!allowNavigation(url, applicationHost(host.window))) event.preventDefault()
  }
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', blockNavigation)
  contents.on('will-redirect', blockNavigation)
  contents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) blockNavigation(event, event.url)
  })
  contents.on('will-attach-webview', (event) => { event.preventDefault() })
  contents.on('login', (event, _details, _authInfo, callback) => { event.preventDefault(); callback() })

  // 兜底：页面在挂载状态下加载完成后再做一次 true→false 跳变。
  // 每个标签只兜底一次，用标记避免 did-finish-load 在后续导航时反复切换。
  contents.on('did-finish-load', () => {
    if (!entry.attached || entry.fallbackRevealDone || contents.isDestroyed()) return
    entry.fallbackRevealDone = true
    note({ event: 'reveal-fallback', tabId })
    scheduleRevealCommit(entry, 'did-finish-load')
  })

  // 页面标题只上报给渲染页的标题层，不让子视图改写主窗口标题。
  contents.on('page-title-updated', (event, title) => {
    event.preventDefault()
    if (host.owner.isDestroyed()) return
    const reported = typeof title === 'string' ? title : ''
    note({ event: 'title', tabId, title: reported })
    host.owner.send(`${CHANNEL}title`, { tabId, title: reported })
  })

  // 只记录 origin：远端标签的 URL 可能带 `?token=`，标记文件不落敏感查询串。
  note({ event: 'create', tabId, partition, origin: originOf(target), userData: safeUserData() })
  try {
    await contents.loadURL(target)
  } catch (error) {
    // A newer create for the same tab may already have replaced this entry.
    if (host.views.get(tabId) === entry) destroyView(host, tabId)
    note({ event: 'create-failed', tabId, origin: originOf(target), error: message(error) })
    return { ok: false, error: message(error) }
  }
  if (host.views.get(tabId) !== entry) return { ok: false, error: 'view replaced by a newer create' }
  note({ event: 'created', tabId, partition, origin: originOf(target) })
  return { ok: true }
}

/** @returns `app.getPath('userData')`，不可用时返回 undefined。 */
function safeUserData() {
  try {
    return app.getPath('userData')
  } catch {
    return undefined
  }
}

/**
 * 处理一个 `create` 请求，异常一律转成 `{ ok: false }`。
 * @param {Electron.IpcMainInvokeEvent} event IPC 事件。
 * @param {unknown} request 入参。
 * @returns {Promise<{ ok: boolean, error?: string }>} 结果。
 */
async function handleCreate(event, request) {
  try {
    const host = hostOf(event)
    const record = request !== null && typeof request === 'object' ? request : {}
    return await createView(host, record)
  } catch (error) {
    return { ok: false, error: message(error) }
  }
}

/**
 * 处理一个 `setBounds` 请求：存下 CSS 像素 bounds，已挂载的视图立刻换算并应用。
 * @param {Electron.IpcMainInvokeEvent} event IPC 事件。
 * @param {unknown} request 入参。
 */
function handleSetBounds(event, request) {
  try {
    const host = hostOf(event)
    if (request === null || typeof request !== 'object') return
    const tabId = typeof request.tabId === 'string' ? request.tabId : ''
    const entry = host.views.get(tabId)
    if (entry === undefined) return
    const bounds = request.bounds
    if (bounds === null || typeof bounds !== 'object') return
    const values = [bounds.x, bounds.y, bounds.width, bounds.height]
    if (!values.every((value) => typeof value === 'number' && Number.isFinite(value))) return
    const next = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height)),
    }
    const first = entry.bounds === undefined
    entry.bounds = next
    if (first) note({ event: 'bounds', tabId, bounds: next, zoom: host.owner.getZoomFactor() })
    if (entry.attached) applyBounds(host, entry)
  } catch (error) {
    console.error('tabs view: setBounds handler failed', error)
  }
}

/**
 * 处理 `show` / `hide` / `destroy`。
 * @param {Electron.IpcMainInvokeEvent} event IPC 事件。
 * @param {unknown} tabId 入参。
 * @param {'show' | 'hide' | 'destroy'} action 动作。
 */
function handleViewAction(event, tabId, action) {
  try {
    const host = hostOf(event)
    if (typeof tabId !== 'string' || tabId === '') return
    if (action === 'show') {
      note({ event: 'show', tabId })
      showView(host, tabId)
      return
    }
    if (action === 'hide') {
      note({ event: 'hide', tabId })
      hideView(host, tabId)
      return
    }
    note({ event: 'destroy-request', tabId })
    destroyView(host, tabId)
  } catch (error) {
    console.error(`tabs view: ${action} handler failed`, error)
  }
}

/** 注册 IPC handler；整个进程只注册一次。 */
function ensureHandlers() {
  if (handlersInstalled) return
  handlersInstalled = true
  ipcMain.handle(`${CHANNEL}create`, handleCreate)
  ipcMain.handle(`${CHANNEL}setBounds`, handleSetBounds)
  ipcMain.handle(`${CHANNEL}show`, (event, tabId) => { handleViewAction(event, tabId, 'show') })
  ipcMain.handle(`${CHANNEL}hide`, (event, tabId) => { handleViewAction(event, tabId, 'hide') })
  ipcMain.handle(`${CHANNEL}destroy`, (event, tabId) => { handleViewAction(event, tabId, 'destroy') })
}

/**
 * 清理一个窗口的全部视图。
 * @param {object} host 窗口 host。
 */
function disposeHost(host) {
  if (host.disposed) return
  host.disposed = true
  for (const tabId of [...host.views.keys()]) destroyView(host, tabId)
  hosts.delete(host.owner.id)
  note({ event: 'dispose', owner: host.owner.id })
}

/**
 * 在主窗口上安装标签视图层：注册 IPC，并接管它创建的每个视图的生命周期。
 *
 * 主窗口关闭或它的 webContents 销毁时销毁全部视图；重复安装同一个窗口为空操作。
 * 所有失败只记录，不向调用方抛出。
 * @param {Electron.BrowserWindow} window 已创建的主窗口。
 * @returns {void}
 */
export function installTabsViews(window) {
  try {
    if (window === undefined || window === null || window.isDestroyed()) return
    const owner = window.webContents
    if (owner === undefined || owner.isDestroyed()) return
    if (hosts.has(owner.id)) return
    const host = { window, owner, views: new Map(), disposed: false }
    hosts.set(owner.id, host)
    ensureHandlers()
    const dispose = () => { disposeHost(host) }
    window.once('closed', dispose)
    owner.once('destroyed', dispose)
    note({ event: 'install', owner: owner.id, electron: process.versions.electron, userData: safeUserData() })
    console.info(`tabs view: installed for window ${owner.id}`)
  } catch (error) {
    console.error('tabs view: install failed', error)
  }
}
