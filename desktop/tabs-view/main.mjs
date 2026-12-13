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
 * 中继边界：视图是主进程的对象，渲染页只能经 `dsh-tabs:*` IPC 触碰它，因此四类中继与
 * 桌面快捷键输入路由都在本模块提供主进程侧的一半，另一半留在插件的 client 层或壳的
 * `keyboard` 模块：
 *
 * - 通知：渲染页在 `create` 里带上 `NOTIFY_SHIM_SOURCE`，本模块在每个 `dom-ready` 把它
 *   和 `window.__dshNotifyTransport` 一起注入视图；shim 经 `console.log` 打出本模块约定
 *   的标记，本模块解析后经 `dsh-tabs:notify` 交给渲染页用应用自身的 `Notification` 重放。
 *   页面权限仍拒绝 `notifications`，shim 报出的授权状态是仿真值（与 `<webview>` 路径同源）。
 * - 剪贴板：本模块在每个标签分区上放开 `clipboard-read` 与 `clipboard-sanitized-write`
 *   两个权限，且仅当请求方 origin 等于该视图的加载 origin；其余权限、设备权限与下载照旧
 *   拒绝。放进视图页面的其他 origin 拿不到剪贴板。放行不等于写一定成功：异步写还要
 *   Chromium 确认文档聚焦，部分控件（账号登录弹窗）自身没有回退。因此渲染页在 `create`
 *   里同时带上 `CLIPBOARD_SHIM_SOURCE`，本模块在每个 `dom-ready` 注入，给
 *   `navigator.clipboard.writeText` 补上 `document.execCommand('copy')` 回退（与
 *   `<webview>` 路径同一份脚本）。写权限的真实放行仍以分区会话为准。
 * - 图片右键菜单：本模块监听视图的 `context-menu`，只转发 `mediaType === 'image'` 的事件；
 *   点击点按主窗口缩放系数换算回渲染页 CSS 像素，渲染页用 `dsh-tabs:execute` 在视图里执行
 *   既有的取图脚本并由应用文档写剪贴板。
 * - 文本/可编辑右键菜单：同一监听对选区文本与可编辑控件弹出主进程原生菜单（OS 菜单在所有
 *   web 内容之上，视图不需要卸下）。终端（xterm）的选区不进入 Chromium 的原生选区，因此
 *   按点击点确认落在 `.xterm` 内后，向该元素派发一次合成 `copy` 事件读取 xterm 自己的选区，
 *   菜单项直接写系统剪贴板。
 * - 桌面快捷键：主进程的 `keyboard` 模块为每个视图调用 `attachNativeGuest`，在
 *   `before-input-event` 上复用同一套绑定匹配：应用级快捷键被拦截并转给渲染页，其余按键
 *   照常进入远端页面。视图销毁时调用返回的 disposer。
 *
 * `dsh-tabs:execute` 是本模块新增的唯一执行面：它由插件的取图脚本使用，语义等价于
 * `<webview>` 元素对 embedder 暴露的 `executeJavaScript`（仅对主框架发送者开放，脚本长度
 * 有上限）。除此之外渲染页不能直接操作视图的 `webContents`。
 *
 * `DSH_TABS_VIEW_LOG` 非空时，关键事件追加为 JSON Lines 标记文件，供验证取证；正常
 * 运行不设置该变量。视图生命周期与 `open`/`setBounds`/`show`/`hide`/`destroy`/`focus`
 * 的失败只写控制台与标记文件，不向调用方抛出，避免拖垮主进程；只有
 * `dsh-tabs:execute` 把异常原样抛回发起求值的渲染页（调用方需要知道脚本失败）。
 *
 * 与 `poc.mjs` 的关系：`poc.mjs` 保留为单视图探针；本模块复用同一套分区命名、会话
 * 安全策略与导航拦截，按标签 id 管理多个视图。
 *
 * 可见性：Electron 44.11.5 的 `WebContentsView` 挂载后页面停在 `visibilityState =
 * hidden`，屏幕上只有视图背景色，重设 bounds、窗口显隐、重绘与重挂都不能让它显示。
 * 只有 `setBackgroundThrottling(false)` 的 true→false 跳变会触发内部 `WasShown`，
 * 因此 `showView()` 在挂载后关闭节流、`hideView()` 在摘除后恢复；代价是显示期间该
 * 视图的后台定时器不节流，隐藏期间已恢复节流。
 *
 * 跨应用后台：显示中的视图关掉节流后，Chromium 对最小化/隐藏窗口的自动降频也会失效。
 * 本模块监听宿主窗口的 `blur`/`focus`/`minimize`/`restore`/`hide`/`show`/`closed`，
 * 防抖维护窗口状态：最小化或隐藏 200 ms 后把显示中的视图恢复到默认节流，窗口恢复可见
 * 后再做一次 true→false 跳变并聚焦，保证重新 `WasShown`；失焦但仍可见的窗口不降频。
 * 窗口事件只处理已挂载（`attached === true`）的视图，不把已 `hide` 的标签挂回来。
 *
 * 隐藏期间静音：`hideView()` 摘除视图后把 webContents 的音频静音，`showView()` 重新
 * 挂载后解除，后台标签不会继续出声。环境变量 `DSH_TABS_VIEW_FREEZE === '1'` 时，隐藏
 * 500 ms 后还会把页面生命周期置为 `frozen`（`Page.setWebLifecycleState`），显示前恢复
 * `active`。冻结只由 `hideView()` 触发：切走标签同样是一次 `hide`，所以该开关开启时后台
 * 标签也会被冻结，代价是冻结期间该标签的通知、流式输出与 IM 消息延迟到切回后才出现。
 * 窗口最小化/隐藏不会触发冻结。未设置该变量时只多出静音，不触碰调试器。
 */
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { app, clipboard, ipcMain, Menu, session, WebContentsView } from 'electron'

/** IPC 通道前缀；preload 侧使用同名通道。 */
const CHANNEL = 'dsh-tabs:'
/** 允许网络访问的协议；其余协议只放行惰性协议（口径同 browser-guests.ts）。 */
const NETWORK_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:'])
/** 不产生网络请求的惰性协议。 */
const INERT_PROTOCOLS = new Set(['about:', 'data:', 'blob:'])
/** 标签 id 长度上限；分区名只由它的 sha256 组成。 */
const MAX_TAB_ID_LENGTH = 256
/** 通知中继标记；shim 用它把一条通知写进视图的 console 流。 */
const NOTIFY_MARKER = '__DSH_TABS_NOTIFY__:'
/** 单条通知 JSON 的上限，超出即丢弃，避免页面把超大对象送进系统通知。 */
const MAX_NOTIFY_BYTES = 8 * 1024
/** 注入脚本（通知 shim）的上限；正常值约 4 KiB。 */
const MAX_RELAY_SCRIPT_LENGTH = 64 * 1024
/** `dsh-tabs:execute` 单次脚本上限；取图脚本约 4 KiB。 */
const MAX_EXECUTE_LENGTH = 256 * 1024
/** 只放开给视图加载 origin 的剪贴板权限。 */
const CLIPBOARD_PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write'])
/** 原生右键菜单的固定标签（与桌面外壳自带菜单的中文文案一致）。 */
const MENU_COPY_LABEL = '复制'
const MENU_CUT_LABEL = '剪切'
const MENU_PASTE_LABEL = '粘贴'
const MENU_SELECT_ALL_LABEL = '全选'
/** 终端选区探测返回文本的上限；超出按“没有选区”处理，避免把整屏内容送进剪贴板。 */
const MAX_TERMINAL_SELECTION_LENGTH = 1024 * 1024
/**
 * 挂载后推迟多少毫秒再做 true→false 跳变。
 * 同一 tick 内调用只会让渲染页变成 visible，合成器不会把新视图放上屏。
 */
const REVEAL_DELAY_MS = 50
/**
 * 窗口最小化/隐藏后多久把状态应用到视图。150–300 ms 内既躲开快速 alt-tab 的来回跳变，
 * 又不会让回到前台后的重绘有可感知的延迟。
 */
const WINDOW_ACTIVITY_DEBOUNCE_MS = 200
/** 触发窗口状态换算的宿主窗口事件；`closed` 也走同一入口做清理。 */
const WINDOW_ACTIVITY_EVENTS = ['blur', 'focus', 'minimize', 'restore', 'hide', 'show', 'closed']
/** `DSH_TABS_VIEW_FREEZE=1` 时才在隐藏后冻结页面；默认关闭，只保留静音。 */
const FREEZE_ENABLED = process.env.DSH_TABS_VIEW_FREEZE === '1'
/**
 * 隐藏后多久仍处于隐藏才冻结。防抖窗口内的重新显示会取消这次冻结；切走标签也是一次
 * `hide`，所以后台标签同样在 500 ms 后被冻结。
 */
const FREEZE_DELAY_MS = 500
/** 冻结/解冻使用的 DevTools 协议版本。 */
const DEBUGGER_PROTOCOL_VERSION = '1.3'
/** 已安装视图的主窗口：webContents id → host。 */
const hosts = new Map()
/** 已配置安全策略的分区名，避免重复注册 `will-download` 监听。 */
const configuredPartitions = new Set()
/** 持久分区当前允许使用剪贴板的 origin；由 `createView` 写入、`destroyView` 删除。 */
const clipboardOrigins = new Map()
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
 *
 * 唯一的例外是每个标签分区自己的加载 origin 上的剪贴板读/写：远端 dsh 的代码块复制
 * 走 `navigator.clipboard.writeText`，粘贴按钮走 `readText`，而会话默认拒绝一切权限。
 * 授权按 origin 判定而不是按分区无条件放行，视图一旦导航到别的 origin 就失去剪贴板；
 * 其余权限（含 `notifications`，通知靠页面层 shim 转接）仍全部拒绝。
 * @param {Electron.Session} browserSession 标签分区会话。
 * @param {() => URL | undefined} currentHost 延迟读取本机 Host。
 * @param {string} partition 该会话的分区名，用于查当前允许的剪贴板 origin。
 */
function installSessionPolicy(browserSession, currentHost, partition) {
  /** @returns 请求 origin 是否等于该分区视图当前的加载 origin。 */
  const clipboardOriginAllowed = (requestingUrl) => {
    const allowed = clipboardOrigins.get(partition)
    return allowed !== undefined && originOf(requestingUrl) === allowed
  }
  browserSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    const requestingUrl = details !== null && typeof details === 'object' && typeof details.requestingUrl === 'string'
      ? details.requestingUrl
      : ''
    callback(CLIPBOARD_PERMISSIONS.has(permission) && clipboardOriginAllowed(requestingUrl))
  })
  browserSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) => {
    const allowed = clipboardOrigins.get(partition)
    return CLIPBOARD_PERMISSIONS.has(permission) && allowed !== undefined && requestingOrigin === allowed
  })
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
 * 读取宿主窗口的可见/最小化/焦点状态。
 *
 * `background` 只覆盖已销毁、不可见与最小化：这些状态下 Chromium 会把页面标成 hidden，
 * 默认节流应当重新接管。失焦但仍可见的窗口归为 `visible-unfocused`，与 `foreground`
 * 一样保持全速——用户能看到的窗口就应该继续渲染。
 * @param {Electron.BrowserWindow} window 宿主窗口。
 * @returns {{ state: 'foreground' | 'visible-unfocused' | 'background', focused: boolean, visible: boolean, minimized: boolean }}
 */
function windowSnapshot(window) {
  const fields = { focused: false, visible: false, minimized: true }
  try {
    if (window.isDestroyed()) return { ...fields, state: 'background' }
    fields.visible = window.isVisible() === true
    fields.minimized = window.isMinimized() === true
    fields.focused = window.isFocused() === true
    if (!fields.visible || fields.minimized) return { ...fields, state: 'background' }
    return { ...fields, state: fields.focused ? 'foreground' : 'visible-unfocused' }
  } catch {
    return { ...fields, state: 'background' }
  }
}

/**
 * 宿主窗口的当前状态（{@link windowSnapshot} 的简写）。
 * @param {Electron.BrowserWindow} window 宿主窗口。
 * @returns {'foreground' | 'visible-unfocused' | 'background'} 窗口状态。
 */
function windowActivity(window) {
  return windowSnapshot(window).state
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
 * @param {object} host 窗口 host。
 * @param {object} entry 视图条目。
 * @param {string} reason 触发来源，写入标记文件。
 */
function revealView(host, entry, reason) {
  if (windowActivity(host.window) === 'background') {
    // 窗口不可见时不做跳变：保持 Chromium 默认节流，等窗口恢复可见后再跳。
    throttleViewForWindow(host, entry, reason)
    return
  }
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
  scheduleRevealCommit(host, entry, reason)
}

/**
 * 在下一帧提交一次新的 true→false 跳变，让合成器真正显示挂载后的视图。
 *
 * 同一标签的重复提交合并为一个定时器；视图隐藏或销毁时由 `hideView` 清除。定时器到点时
 * 窗口已最小化/隐藏则不做跳变，改为恢复默认节流，避免定时器在窗口不可见期间把节流关掉。
 *
 * @param {object} host 窗口 host。
 * @param {object} entry 视图条目。
 * @param {string} reason 触发来源，写入标记文件。
 */
function scheduleRevealCommit(host, entry, reason) {
  if (entry.revealTimer !== undefined) clearTimeout(entry.revealTimer)
  entry.revealTimer = setTimeout(() => {
    entry.revealTimer = undefined
    if (!entry.attached) return
    const contents = entry.view.webContents
    if (contents.isDestroyed()) return
    if (windowActivity(host.window) === 'background') {
      throttleViewForWindow(host, entry, reason)
      return
    }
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
 * 当前挂载到窗口的视图。
 *
 * 窗口事件只处理这些视图：已 `hide` 的标签由 `hideView()` 自己恢复节流，窗口事件既不能
 * 把它们重新挂上，也不能替它们做跳变。
 * @param {object} host 窗口 host。
 * @returns {object[]} 已挂载且未销毁的视图条目。
 */
function displayedEntries(host) {
  const entries = []
  for (const entry of host.views.values()) {
    if (!entry.attached || entry.destroying) continue
    if (entry.view.webContents.isDestroyed()) continue
    entries.push(entry)
  }
  return entries
}

/**
 * 让显示中的视图回到 Chromium 的自动降频（窗口最小化/隐藏时）。
 *
 * 同一状态重复调用为空操作：`entry.throttled` 已是 true 时不再写标记。尚未提交的 reveal
 * 跳变会被取消，否则它会在窗口不可见时把节流重新关掉。
 * @param {object} host 窗口 host。
 * @param {object} entry 视图条目。
 * @param {string} reason 触发来源，写入标记文件。
 */
function throttleViewForWindow(host, entry, reason) {
  if (entry.throttled === true) return
  const contents = entry.view.webContents
  if (contents.isDestroyed()) return
  if (entry.revealTimer !== undefined) {
    clearTimeout(entry.revealTimer)
    entry.revealTimer = undefined
  }
  try {
    contents.setBackgroundThrottling(true)
    entry.throttled = true
    note({ event: 'window-background', tabId: entry.tabId, reason })
  } catch (error) {
    note({ event: 'window-background-failed', tabId: entry.tabId, reason, error: message(error) })
    console.error('tabs view: setBackgroundThrottling(true) for window failed', error)
  }
}

/**
 * 窗口恢复可见后把显示中的视图恢复全速并触发重绘。
 *
 * 复用 {@link revealView} 的 true→false 跳变：先 `setBackgroundThrottling(false)`，下一帧
 * 再 true→false 提交一次，确保视图重新 `WasShown`。焦点只在窗口不再处于 background 时交给
 * 视图，避免把输入焦点送进最小化窗口。
 * @param {object} host 窗口 host。
 * @param {object} entry 视图条目。
 * @param {string} reason 触发来源，写入标记文件。
 */
function resumeViewForWindow(host, entry, reason) {
  const contents = entry.view.webContents
  if (contents.isDestroyed()) return
  note({ event: 'window-foreground', tabId: entry.tabId, reason })
  revealView(host, entry, reason)
  if (windowActivity(host.window) === 'background') return
  try {
    contents.focus()
  } catch (error) {
    console.error('tabs view: focus after window restore failed', error)
  }
}

/**
 * 把窗口事件算出的状态应用到显示中的视图。
 *
 * 先读取窗口状态再取视图：最小化/隐藏时对显示中的视图恢复默认节流；从 background 回到
 * 可见（包括恢复后仍失焦）时做跳变恢复；`foreground` 与 `visible-unfocused` 之间切换不触碰
 * 视图——失焦但仍可见的窗口保持全速。重复状态不处理，快速切换由防抖合并。
 * @param {object} host 窗口 host。
 * @param {string} reason 触发来源，写入标记文件。
 */
function applyWindowActivity(host, reason) {
  if (host.disposed) return
  const snapshot = windowSnapshot(host.window)
  if (snapshot.state === host.activity) return
  const previous = host.activity
  host.activity = snapshot.state
  note({
    event: 'window-activity',
    state: snapshot.state,
    focused: snapshot.focused,
    visible: snapshot.visible,
    minimized: snapshot.minimized,
    reason,
  })
  if (snapshot.state === 'background') {
    for (const entry of displayedEntries(host)) throttleViewForWindow(host, entry, reason)
    return
  }
  if (previous !== 'background') return
  for (const entry of displayedEntries(host)) resumeViewForWindow(host, entry, reason)
}

/**
 * 防抖处理宿主窗口事件：快速 alt-tab 只在最后一次事件
 * {@link WINDOW_ACTIVITY_DEBOUNCE_MS} 毫秒后应用一次状态。
 * @param {object} host 窗口 host。
 * @param {string} event 窗口事件名。
 */
function scheduleWindowActivity(host, event) {
  if (host.disposed) return
  host.activityEvent = event
  if (host.activityTimer !== undefined) clearTimeout(host.activityTimer)
  host.activityTimer = setTimeout(() => {
    host.activityTimer = undefined
    applyWindowActivity(host, host.activityEvent ?? event)
  }, WINDOW_ACTIVITY_DEBOUNCE_MS)
}

/**
 * 清掉隐藏后待执行的冻结定时器；显示或销毁时调用。
 * @param {object} entry 视图条目。
 */
function cancelFreeze(entry) {
  if (entry.freezeTimer === undefined) return
  clearTimeout(entry.freezeTimer)
  entry.freezeTimer = undefined
}

/**
 * 设置视图静音并记录读回的状态。
 *
 * 静音失败不能影响隐藏/显示，因此异常与读回失败都只记录；标记里带 `muted` 读回值。
 * @param {object} entry 视图条目。
 * @param {boolean} muted 是否静音。
 */
function setViewMuted(entry, muted) {
  try {
    const contents = entry.view.webContents
    if (contents.isDestroyed()) return
    contents.setAudioMuted(muted)
    note({ event: muted ? 'mute' : 'unmute', tabId: entry.tabId, muted: contents.isAudioMuted() })
  } catch (error) {
    note({ event: muted ? 'mute-failed' : 'unmute-failed', tabId: entry.tabId, error: message(error) })
    console.error(`tabs view: setAudioMuted(${muted}) failed`, error)
  }
}

/** @returns 本模块（或页面自己）的调试器是否已 attach。 */
function debuggerAttached(entry) {
  try {
    const contents = entry.view.webContents
    return !contents.isDestroyed() && contents.debugger.isAttached()
  } catch {
    return false
  }
}

/**
 * 把已隐藏的视图页面冻结，停掉它的定时器与渲染输出。
 *
 * 先 attach 调试器（已 attach 就复用），再发送 `Page.setWebLifecycleState`。冻结是异步
 * 命令：往返期间视图被重新显示时，`showView()` 已经发出 `active`，这里不再补记 `frozen`。
 * 失败只写控制台与 `freeze-failed` 标记，不向调用方抛出。
 * @param {object} entry 视图条目。
 */
function freezeView(entry) {
  if (entry.destroying || entry.frozen || !entry.hidden) return
  const contents = entry.view.webContents
  if (contents.isDestroyed()) return
  const debuggerSession = contents.debugger
  try {
    if (!debuggerSession.isAttached()) debuggerSession.attach(DEBUGGER_PROTOCOL_VERSION)
  } catch (error) {
    note({ event: 'freeze-failed', tabId: entry.tabId, error: message(error) })
    console.error('tabs view: debugger attach for freeze failed', error)
    return
  }
  void debuggerSession.sendCommand('Page.setWebLifecycleState', { state: 'frozen' })
    .then(() => {
      if (entry.destroying || !entry.hidden || contents.isDestroyed()) return
      entry.frozen = true
      note({ event: 'freeze', tabId: entry.tabId })
    })
    .catch((error) => {
      note({ event: 'freeze-failed', tabId: entry.tabId, error: message(error) })
      console.error('tabs view: freeze failed', error)
    })
}

/**
 * 解冻视图：把页面生命周期恢复为 `active`，失败重试一次。
 *
 * 不管结果如何都会清掉 `frozen` 标记；调试器保持 attach，供下一次隐藏复用，销毁视图时
 * 才 detach。失败只在最终重试后记录，显示流程照常继续。
 * @param {object} entry 视图条目。
 * @returns {Promise<boolean>} 是否成功恢复。
 */
async function unfreezeView(entry) {
  const contents = entry.view.webContents
  if (contents.isDestroyed()) {
    entry.frozen = false
    return false
  }
  const debuggerSession = contents.debugger
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      if (!debuggerSession.isAttached()) debuggerSession.attach(DEBUGGER_PROTOCOL_VERSION)
      await debuggerSession.sendCommand('Page.setWebLifecycleState', { state: 'active' })
      entry.frozen = false
      note({ event: 'unfreeze', tabId: entry.tabId })
      return true
    } catch (error) {
      if (attempt === 2) {
        note({ event: 'unfreeze-failed', tabId: entry.tabId, error: message(error) })
        console.error('tabs view: unfreeze failed', error)
      }
    }
  }
  entry.frozen = false
  return false
}

/**
 * 安排隐藏后的冻结：{@link FREEZE_DELAY_MS} 到点仍处于隐藏（`entry.attached === false`
 * 且 `entry.hidden === true`）才真正冻结。重复隐藏会重置防抖窗口。
 * @param {object} entry 视图条目。
 */
function scheduleFreeze(entry) {
  if (!FREEZE_ENABLED || entry.destroying) return
  cancelFreeze(entry)
  entry.freezeTimer = setTimeout(() => {
    entry.freezeTimer = undefined
    if (entry.attached || !entry.hidden || entry.destroying) return
    freezeView(entry)
  }, FREEZE_DELAY_MS)
}

/**
 * 把一个标签视图挂到窗口内容视图；已挂载时只重算 bounds。
 *
 * 冻结开启时先恢复页面生命周期再挂载：冻结的页面即使重新挂上也不会渲染，必须等
 * `Page.setWebLifecycleState: active` 往返完成。挂载完成后解除静音。
 * @param {object} host 窗口 host。
 * @param {string} tabId 标签 id。
 */
async function showView(host, tabId) {
  const entry = host.views.get(tabId)
  if (entry === undefined || host.window.isDestroyed() || entry.view.webContents.isDestroyed()) return
  entry.hidden = false
  cancelFreeze(entry)
  if (FREEZE_ENABLED && (entry.frozen || debuggerAttached(entry))) await unfreezeView(entry)
  // 解冻是异步命令，期间可能又收到 hide/destroy：此时不再挂载，避免把隐藏视图放上屏。
  if (entry.hidden || entry.destroying || host.views.get(tabId) !== entry) return
  if (host.window.isDestroyed() || entry.view.webContents.isDestroyed()) return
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
  revealView(host, entry, 'show')
  if (windowActivity(host.window) !== 'background') {
    try {
      entry.view.webContents.focus()
    } catch (error) {
      console.error('tabs view: focus failed', error)
    }
  }
  setViewMuted(entry, false)
}

/**
 * 从窗口内容视图移除标签视图，保留视图与 webContents 继续运行。
 * @param {object} host 窗口 host。
 * @param {string} tabId 标签 id。
 */
function hideView(host, tabId) {
  const entry = host.views.get(tabId)
  if (entry === undefined) return
  entry.hidden = true
  if (entry.attached) {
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
  setViewMuted(entry, true)
  scheduleFreeze(entry)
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
  entry.destroying = true
  entry.hidden = true
  cancelFreeze(entry)
  // A native context menu outlives its trigger only until the next gesture; a
  // view that is being destroyed can no longer serve its edit actions.
  closeNativeMenu(host)
  host.views.delete(tabId)
  hideView(host, tabId)
  if (typeof entry.detachInput === 'function') {
    try {
      entry.detachInput()
    } catch (error) {
      console.error('tabs view: keyboard detach failed', error)
    }
    entry.detachInput = undefined
  }
  clipboardOrigins.delete(entry.partition)
  // 冻结用的调试器必须在本视图关闭前 detach，否则会一直挂在该 webContents 上。
  if (FREEZE_ENABLED) {
    try {
      if (!entry.view.webContents.isDestroyed() && entry.view.webContents.debugger.isAttached()) {
        entry.view.webContents.debugger.detach()
      }
    } catch (error) {
      console.error('tabs view: debugger detach failed', error)
    }
  }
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
 * 通知 shim 的传输钩子。
 *
 * 插件注入的 `NOTIFY_SHIM_SOURCE` 只认得 `window.__dshNotifyTransport(item)`：钩子存在时
 * 一条通知经固定的 console 标记送出，不存在时退回页面内队列（`<webview>` 路径的用法）。
 * 本模块注入钩子后监听视图的 `console-message`，把标记行解析成载荷再转给渲染页。
 * @returns {string} 在 shim 之前注入的脚本。
 */
function notifyTransportSource() {
  return `(function installDshTabsNotifyTransport() {
  try {
    window.__dshNotifyTransport = function (item) {
      try { console.log(${JSON.stringify(NOTIFY_MARKER)} + JSON.stringify(item)); } catch (error) {}
    };
  } catch (error) {}
}())`
}

/**
 * 解析一条 console 标记行里的通知载荷。
 *
 * 载荷来自远端页面，按字段重建并限制长度，不把任意对象透传给渲染页的
 * `playRemoteNotification`。
 * @param {string} message 视图 console 的完整文本。
 * @returns {{ kind: 'notify', title: string, body?: string, icon?: string, tag?: string, requireInteraction?: boolean, silent?: boolean, data?: unknown } | null}
 */
function parseNotifyMessage(message) {
  if (typeof message !== 'string' || !message.startsWith(NOTIFY_MARKER)) return null
  const encoded = message.slice(NOTIFY_MARKER.length)
  if (encoded.length === 0 || encoded.length > MAX_NOTIFY_BYTES) return null
  let parsed
  try {
    parsed = JSON.parse(encoded)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  if (typeof parsed.title !== 'string' || parsed.title.trim() === '') return null
  /**
   * @param {unknown} value 候选文本。
   * @param {number} limit 最大长度。
   * @returns {string | undefined} 合法文本。
   */
  const text = (value, limit) => (typeof value === 'string' && value !== '' && value.length <= limit ? value : undefined)
  /** @type {Record<string, unknown>} */
  const payload = { kind: 'notify', title: parsed.title.slice(0, 512) }
  const body = text(parsed.body, 4096)
  const icon = text(parsed.icon, 8192)
  const tag = text(parsed.tag, 512)
  if (body !== undefined) payload.body = body
  if (icon !== undefined) payload.icon = icon
  if (tag !== undefined) payload.tag = tag
  if (parsed.requireInteraction === true) payload.requireInteraction = true
  if (parsed.silent === true) payload.silent = true
  if (parsed.data !== undefined && parsed.data !== null) payload.data = parsed.data
  return payload
}

/**
 * 转发视图图片右键菜单所需的参数。
 * @param {Electron.ContextMenuParams} params Electron 的右键参数。
 * @returns {{ x: number, y: number, mediaType: 'image', srcURL: string }} 去掉无关字段的参数。
 */
function imageMenuParams(params) {
  return {
    x: Number.isFinite(params.x) ? params.x : 0,
    y: Number.isFinite(params.y) ? params.y : 0,
    mediaType: 'image',
    srcURL: typeof params.srcURL === 'string' ? params.srcURL : '',
  }
}

/** 关闭本窗口弹出的原生菜单（如果有）。 */
function closeNativeMenu(host) {
  const menu = host.menu
  if (menu === undefined) return
  host.menu = undefined
  try {
    menu.closePopup()
  } catch (error) {
    console.error('tabs view: menu.closePopup failed', error)
  }
}

/**
 * 在拥有该视图的主窗口上弹出一个原生菜单。
 *
 * 原生菜单是 OS 层弹窗，位于所有 web 内容（含子视图）之上，因此弹出时视图保持挂载，
 * 不需要像应用文档自绘的图片菜单那样先摘视图。菜单关闭（含窗口销毁）后清掉句柄。
 * @param {object} host 窗口 host。
 * @param {string} tabId 触发菜单的标签 id（标记用）。
 * @param {'selection' | 'editable' | 'terminal'} kind 菜单类别（标记用）。
 * @param {Electron.MenuItemConstructorOptions[]} template 菜单项。
 */
function popupNativeMenu(host, tabId, kind, template) {
  if (host.window.isDestroyed() || host.owner.isDestroyed()) return
  closeNativeMenu(host)
  try {
    const menu = Menu.buildFromTemplate(template)
    host.menu = menu
    menu.popup({
      window: host.window,
      callback: () => {
        if (host.menu === menu) host.menu = undefined
      },
    })
    note({ event: 'native-menu', tabId, kind, items: template.length })
  } catch (error) {
    host.menu = undefined
    console.error('tabs view: native context menu failed', error)
  }
}

/**
 * 对视图执行一个编辑动作；视图可能已在菜单打开期间被销毁，失败只记录。
 * @param {Electron.WebContents} contents 视图的 webContents。
 * @param {'cut' | 'copy' | 'paste' | 'selectAll'} action 动作。
 */
function runEditAction(contents, action) {
  try {
    contents[action]()
  } catch (error) {
    console.error(`tabs view: webContents.${action} failed`, error)
  }
}

/**
 * 可编辑控件的原生菜单；`editFlags` 缺省时按可用处理（Electron 通常会给出）。
 * @param {Electron.WebContents} contents 视图的 webContents。
 * @param {Electron.ContextMenuParams['editFlags']} flags Electron 的能力标记。
 * @returns {Electron.MenuItemConstructorOptions[]} 剪切/复制/粘贴/全选。
 */
function editableMenuTemplate(contents, flags) {
  const can = (name) => flags === undefined || flags === null || flags[name] !== false
  return [
    { label: MENU_CUT_LABEL, enabled: can('canCut'), click: () => { runEditAction(contents, 'cut') } },
    { label: MENU_COPY_LABEL, enabled: can('canCopy'), click: () => { runEditAction(contents, 'copy') } },
    { label: MENU_PASTE_LABEL, enabled: can('canPaste'), click: () => { runEditAction(contents, 'paste') } },
    { type: 'separator' },
    { label: MENU_SELECT_ALL_LABEL, enabled: can('canSelectAll'), click: () => { runEditAction(contents, 'selectAll') } },
  ]
}

/**
 * xterm 选区的探测脚本。
 *
 * xterm 5/6 的选区是自绘的，Chromium 的原生选区为空，`params.selectionText` 也就拿不到。
 * xterm 在 `.xterm` 元素上注册了 `copy` 监听，把选区写进事件的 `clipboardData`；这里在
 * 点击点命中的终端元素上派发一次不冒泡的合成 `copy`，读回同一段文本。只有点击点确实落在
 * 终端里才探测，避免页面上别处的旧选区误弹菜单。
 * @param {number} x 点击点 x（视图 CSS 像素）。
 * @param {number} y 点击点 y（视图 CSS 像素）。
 * @returns {string} 在视图主 world 里求值的脚本。
 */
function selectionProbeSource(x, y) {
  return `(() => {
  const selection = window.getSelection();
  if (selection !== null && String(selection) !== '') return { source: 'native', text: String(selection) };
  const hit = document.elementFromPoint(${JSON.stringify(Number.isFinite(x) ? x : 0)}, ${JSON.stringify(Number.isFinite(y) ? y : 0)});
  const terminal = hit !== null && typeof hit.closest === 'function' ? hit.closest('.xterm') : null;
  if (terminal === null) return { source: 'none', text: '' };
  try {
    const data = new DataTransfer();
    terminal.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, cancelable: true }));
    return { source: data.getData('text/plain') === '' ? 'none' : 'xterm', text: data.getData('text/plain') };
  } catch (error) {
    return { source: 'error', text: '' };
  }
})()`
}

/**
 * 为一个标签创建视图并加载 URL；已有视图先销毁（刷新语义）。
 * @param {object} host 窗口 host。
 * @param {{ tabId: string, url: string, notifyShim?: string }} request 创建请求。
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
  const notifyShim = typeof request?.notifyShim === 'string'
    && request.notifyShim.length > 0 && request.notifyShim.length <= MAX_RELAY_SCRIPT_LENGTH
    ? request.notifyShim
    : ''
  const clipboardShim = typeof request?.clipboardShim === 'string'
    && request.clipboardShim.length > 0 && request.clipboardShim.length <= MAX_RELAY_SCRIPT_LENGTH
    ? request.clipboardShim
    : ''

  destroyView(host, tabId)

  const partition = partitionOf(tabId)
  clipboardOrigins.set(partition, parsed.origin)
  const browserSession = session.fromPartition(partition)
  if (!configuredPartitions.has(partition)) {
    configuredPartitions.add(partition)
    installSessionPolicy(browserSession, () => applicationHost(host.window), partition)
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
    hidden: true,
    frozen: false,
    freezeTimer: undefined,
    destroying: false,
    bounds: undefined,
    tabId,
    throttled: true,
    fallbackRevealDone: false,
    revealTimer: undefined,
    notifyShim,
    clipboardShim,
    detachInput: undefined,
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

  // 桌面快捷键：复用主进程 keyboard 模块 attachInput 的绑定匹配与转发语义。
  // 返回值是幂等 disposer；输入适配器缺失（旧壳）时视图仍可正常加载与输入。
  if (host.input !== undefined && typeof host.input.attachNativeGuest === 'function') {
    try {
      const detach = host.input.attachNativeGuest(host.window, contents, tabId)
      entry.detachInput = typeof detach === 'function' ? detach : undefined
      note({ event: 'input-attached', tabId })
    } catch (error) {
      note({ event: 'input-attach-failed', tabId, error: message(error) })
      console.error('tabs view: keyboard attach failed', error)
    }
  }

  // 页面层 relay 在各就绪文档里重新安装：通知 shim（传输钩子把通知写进 console 流，
  // 由下面的 console-message 监听解析后转给渲染页）与剪贴板写回退（异步写被拒或页面
  // 没有 Clipboard API 时回落 `execCommand('copy')`，见 clipboard-relay.ts）。
  contents.on('dom-ready', () => {
    if (contents.isDestroyed()) return
    if (entry.notifyShim !== '') {
      void contents.executeJavaScript(`${notifyTransportSource()}\n;${entry.notifyShim}`, false)
        .catch((error) => {
          note({ event: 'notify-shim-failed', tabId, error: message(error) })
        })
    }
    if (entry.clipboardShim !== '') {
      void contents.executeJavaScript(entry.clipboardShim, false)
        .catch((error) => {
          note({ event: 'clipboard-shim-failed', tabId, error: message(error) })
        })
    }
  })
  contents.on('console-message', (details) => {
    const payload = parseNotifyMessage(details?.message)
    if (payload === null) return
    if (host.owner.isDestroyed()) return
    note({ event: 'notify', tabId, title: payload.title })
    host.owner.send(`${CHANNEL}notify`, { tabId, payload })
  })

  // 右键分四类：
  // 1. 图片：保持应用文档自绘菜单（取图与写剪贴板都在渲染页与视图之间完成），坐标换算回
  //    渲染页 CSS 像素（bounds 与 zoom 的逆变换），渲染页按同一坐标系摆放菜单。
  // 2. 选区文本：原生「复制」菜单，作用于本视图的 webContents（role 会绑定到窗口页，
  //    不是子视图，因此显式调用）。
  // 3. 可编辑控件：原生剪切/复制/粘贴/全选菜单。
  // 4. 其他：xterm 自绘选区在视图主 world 里探测；有选区才弹原生「复制」，否则不弹。
  // 原生菜单是 OS 弹层，位于视图之上，所以这几种情况都不卸下视图。
  contents.on('context-menu', (_event, params) => {
    if (params === null || typeof params !== 'object') return
    if (params.mediaType === 'image') {
      if (entry.bounds === undefined || host.owner.isDestroyed()) return
      const zoom = host.owner.getZoomFactor()
      const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
      const x = entry.bounds.x + (Number.isFinite(params.x) ? params.x : 0) / scale
      const y = entry.bounds.y + (Number.isFinite(params.y) ? params.y : 0) / scale
      note({ event: 'context-menu', tabId, x: Math.round(x), y: Math.round(y) })
      host.owner.send(`${CHANNEL}context-menu`, {
        tabId,
        params: imageMenuParams(params),
        x: Math.round(x),
        y: Math.round(y),
      })
      return
    }
    if (typeof params.selectionText === 'string' && params.selectionText.length > 0) {
      popupNativeMenu(host, tabId, 'selection', [{
        label: MENU_COPY_LABEL,
        enabled: params.editFlags === undefined || params.editFlags === null || params.editFlags.canCopy !== false,
        click: () => { runEditAction(contents, 'copy') },
      }])
      return
    }
    if (params.isEditable === true) {
      popupNativeMenu(host, tabId, 'editable', editableMenuTemplate(contents, params.editFlags))
      return
    }
    // Chromium 没有选区文本，可能是 xterm 的自绘选区：向页面确认后再弹菜单。
    // `params.x/y` 是窗口内容坐标（DIP），`elementFromPoint` 用页面 CSS 像素，
    // 与 bounds 上报一样按主窗口缩放系数换算。
    const zoom = host.owner.getZoomFactor()
    const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
    const cssX = (Number.isFinite(params.x) ? params.x : 0) / scale
    const cssY = (Number.isFinite(params.y) ? params.y : 0) / scale
    void contents.executeJavaScript(selectionProbeSource(cssX, cssY), false)
      .then((found) => {
        if (host.views.get(tabId) !== entry || contents.isDestroyed()) return
        if (found === null || typeof found !== 'object') return
        const text = typeof found.text === 'string' ? found.text : ''
        if (text === '' || text.length > MAX_TERMINAL_SELECTION_LENGTH) return
        note({ event: 'terminal-selection', tabId, source: String(found.source), chars: text.length })
        popupNativeMenu(host, tabId, 'terminal', [{
          label: MENU_COPY_LABEL,
          click: () => {
            try {
              // Electron builds seen in this shell return a Promise here; a
              // rejection must not surface as an unhandled rejection.
              const written = clipboard.writeText(text)
              if (written !== null && typeof written === 'object' && typeof written.then === 'function') {
                written.catch((error) => {
                  console.error('tabs view: clipboard.writeText failed', error)
                })
              }
            } catch (error) {
              console.error('tabs view: clipboard.writeText failed', error)
            }
          },
        }])
      })
      .catch((error) => {
        note({ event: 'context-menu-probe-failed', tabId, error: message(error) })
      })
  })

  // 兜底：页面在挂载状态下加载完成后再做一次 true→false 跳变。
  // 每个标签只兜底一次，用标记避免 did-finish-load 在后续导航时反复切换。
  contents.on('did-finish-load', () => {
    if (!entry.attached || entry.fallbackRevealDone || contents.isDestroyed()) return
    entry.fallbackRevealDone = true
    note({ event: 'reveal-fallback', tabId })
    scheduleRevealCommit(host, entry, 'did-finish-load')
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
      void showView(host, tabId).catch((error) => {
        console.error('tabs view: show failed', error)
      })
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

/**
 * 在视图页面里执行一段脚本，供渲染页的取图脚本使用。
 *
 * 语义等价于 `<webview>` 元素对 embedder 暴露的 `executeJavaScript`：只接受主框架的
 * 调用，tabId 必须是本窗口自己的视图，脚本长度有上限。异常原样抛回渲染页。
 * @param {Electron.IpcMainInvokeEvent} event IPC 事件。
 * @param {{ tabId?: unknown, code?: unknown }} request 入参。
 * @returns {Promise<unknown>} 脚本结果。
 */
async function handleExecute(event, request) {
  const host = hostOf(event)
  if (request === null || typeof request !== 'object') throw new Error('dsh-tabs: invalid execute request')
  const tabId = typeof request.tabId === 'string' ? request.tabId : ''
  const code = typeof request.code === 'string' ? request.code : ''
  if (tabId === '' || code === '' || code.length > MAX_EXECUTE_LENGTH) throw new Error('dsh-tabs: invalid execute request')
  const entry = host.views.get(tabId)
  if (entry === undefined || entry.view.webContents.isDestroyed()) throw new Error('dsh-tabs: no such tab view')
  note({ event: 'execute', tabId, bytes: code.length })
  return await entry.view.webContents.executeJavaScript(code, false)
}

/**
 * 把焦点交还一个已挂载的标签视图；菜单关闭后用它恢复页面输入。
 * @param {Electron.IpcMainInvokeEvent} event IPC 事件。
 * @param {unknown} tabId 入参。
 */
function handleFocus(event, tabId) {
  try {
    const host = hostOf(event)
    if (typeof tabId !== 'string' || tabId === '') return
    const entry = host.views.get(tabId)
    if (entry === undefined || !entry.attached || entry.view.webContents.isDestroyed()) return
    entry.view.webContents.focus()
  } catch (error) {
    console.error('tabs view: focus handler failed', error)
  }
}

/** 注册 IPC handler；整个进程只注册一次。 */
function ensureHandlers() {
  if (handlersInstalled) return
  handlersInstalled = true
  ipcMain.handle(`${CHANNEL}create`, handleCreate)
  ipcMain.handle(`${CHANNEL}setBounds`, handleSetBounds)
  ipcMain.handle(`${CHANNEL}execute`, handleExecute)
  ipcMain.handle(`${CHANNEL}focus`, (event, tabId) => { handleFocus(event, tabId) })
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
  if (host.activityTimer !== undefined) {
    clearTimeout(host.activityTimer)
    host.activityTimer = undefined
  }
  if (typeof host.detachWindow === 'function') {
    host.detachWindow()
    host.detachWindow = undefined
  }
  closeNativeMenu(host)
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
 * @param {{ attachNativeGuest?: (window: Electron.BrowserWindow, contents: Electron.WebContents, name: string) => () => void }} [input]
 *   主进程 keyboard 模块的输入适配器；缺省时视图不转发应用级快捷键。
 * @returns {void}
 */
export function installTabsViews(window, input) {
  try {
    if (window === undefined || window === null || window.isDestroyed()) return
    const owner = window.webContents
    if (owner === undefined || owner.isDestroyed()) return
    if (hosts.has(owner.id)) return
    const host = {
      window,
      owner,
      views: new Map(),
      disposed: false,
      input,
      menu: undefined,
      activity: windowActivity(window),
      activityTimer: undefined,
      activityEvent: undefined,
      detachWindow: undefined,
    }
    hosts.set(owner.id, host)
    ensureHandlers()
    // 窗口事件在销毁/清理时成对移除；`closed` 也走同一入口，由 disposeHost 统一回收。
    const windowListeners = []
    const onWindowEvent = (event) => {
      if (event === 'closed') {
        disposeHost(host)
        return
      }
      scheduleWindowActivity(host, event)
    }
    for (const event of WINDOW_ACTIVITY_EVENTS) {
      const listener = () => { onWindowEvent(event) }
      window.on(event, listener)
      windowListeners.push(() => {
        try {
          window.removeListener(event, listener)
        } catch (error) {
          console.error('tabs view: window listener removal failed', error)
        }
      })
    }
    host.detachWindow = () => {
      for (const detach of windowListeners.splice(0)) detach()
    }
    owner.once('destroyed', () => { disposeHost(host) })
    note({ event: 'install', owner: owner.id, electron: process.versions.electron, userData: safeUserData() })
    console.info(`tabs view: installed for window ${owner.id}`)
  } catch (error) {
    console.error('tabs view: install failed', error)
  }
}
