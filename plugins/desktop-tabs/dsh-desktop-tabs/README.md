# dsh-desktop-tabs

desktop 端多 host 标签页原型：在 Windows 标题栏菜单右侧画一条标签条，每个远端标签各自
持有一个视图，**切走只隐藏、不卸载**：旧标签的文档状态、滚动位置、连接与在页任务都保留，
切回时直接露出；本机标签隐藏整个视图层，露出原生界面。视图有两种承载：桌面壳发布
`window.dshDesktop.tabViews` 时是主进程的 `WebContentsView`（见「自建 WebContentsView
视图层」），否则是 `dshDesktop.browser` 租约下的 `<webview>`。每个远端标签行尾有一个
`⋯` **标签操作菜单**：**`⟳` 刷新**（卸载该标签的内容并
重新建立连接）、**`⟲` 重启**（关闭由本应用管理的 dsh 进程后重新拉起）、**`⏻` 关闭**
（关闭远端 dsh 与 tmux 会话后关闭该标签页）、**`✕` 断开**
（关闭该标签页，只断开本地侧）。只有前台标签固定显示 `⋯` 与 `✕`，非前台标签在悬停或键盘
聚焦时才显示这两个按钮。
`+` 面板管理**已保存连接**、`~/.ssh/config` 的 SSH 主机与 `wsl.exe -l -v` 的 WSL 发行版：
搜索筛选、分组折叠、悬停编辑/删除、右侧启动参数面板（账号、工作路径、启动命令）；连接分
**SSH**（`ssh -L` 隧道）与 **WSL**（WSL2 localhost 转发直连，无隧道）两种方式。激活一个需要
连接的标签时**立即**切到该标签的空白占位页并显示连接日志（轮询
`/desktop-tabs/api/connections`），连接成功后再加载 webview。

**本插件由两个外壳共用，但只在一处以 UI 呈现。** host 半（`src/index.ts` + `src/remote/**`）
是 SSH 远程连接的唯一实现与唯一配置来源，`web` profile（Tauri 壳 `dsh-gui.exe`）与
`desktop` profile 都安装它：两边都经 `/desktop-tabs/api/*` 建连、读写同一份
`<DSH_HOME>/gui/desktop-tabs.json`，远端 `dsh-gui` tmux 会话与磁盘 token 文件也共享，因此
任一边断开后另一边可以直接接上同一个远端会话。browser 半仍只在 desktop 壳里工作：普通
`dsh web` 页面拿不到 `window.dshDesktop.browser`，`apply()` 直接返回，标签条、`+` 面板、
设置面板与远端视图都不渲染——`web` profile 只多出路由与 host 半，不改动既有页面。

## 与 Tauri 壳共用

Tauri 壳（`web` profile）的 SSH 远程连接不再有自己的 `ssh2` 实现，而是复用本插件：

| 维度 | 共用方式 |
|---|---|
| 后端 | Tauri 的 Rust 命令代理本插件的 `/desktop-tabs/api/*`（`GET`/`PUT tabs`、`GET connections`、`POST connections/<id>/up`、`POST connections/<id>/down`、`GET ssh-hosts`、`GET wsl-hosts`），拿到 `up` 返回的 `url` 后由外壳创建子 webview |
| 配置 | 同一份 `<DSH_HOME>/gui/desktop-tabs.json` 的 `connections`（SSH 与 WSL 两种 `type`）；`tabs` 仍是 desktop 打开标签的列表，Tauri 只读它做保留式回写，Tauri 自己的标签仍在自己的 `localStorage` |
| 远端会话 | 同一套 `dsh-gui` tmux 会话、`$HOME/.dsh-gui-remote.log` 与 `.dsh-gui-remote.token`（见「远程连接生命周期」） |
| UI 控件 | `src/client/ui/connection-list.js` 与 `src/client/ui/connection-settings.js` 是**无 import 的纯 DOM ESM 工厂**：desktop 的 `tabs.ts` 直接 import，Tauri 构建把它们原样复制到 `src-tauri/ui/` 并挂到 `window.__dshRemoteUi`；两边因此渲染同一份三组列表与「账号」设置页 |
| 认证 | 统一为只走本机 `ssh`（`BatchMode=yes`）：`~/.ssh/config` + ssh-agent + 免口令密钥；不再有密码、上传密钥或 `~/.ssh/config` 之外的凭据来源 |

代价是 password 认证消失（desktop 实现从不做交互认证）；Windows 需要系统 OpenSSH 的
`ssh.exe`。失败文案与本文档都按此说明。

## 结构

| 部件 | 文件 | 职责 |
|---|---|---|
| host 半 | `src/index.ts` | 注册 `/desktop-tabs/api/tabs` 的 `GET`/`HEAD`/`PUT`，并在同一 effect 内挂载远程连接路由，把 `{ tabs, connections }` 交给连接管理器 |
| host 半 | `src/targets.ts` | 读写 `<DSH_HOME>/gui/desktop-tabs.json`：解析 `url`、`port` + `tokenFile`、`ssh`、`wsl`、`type`、`account`，校验并原子替换 `tabs` 与 `connections` 两个列表 |
| host 半 | `src/remote/**` | 远程连接路由与连接管理器（经 `registerRemoteConnections` 挂载；远端 dsh 在 `dsh-gui` tmux 会话中长期存活，SSH 与 WSL 共用该会话，见「远程连接生命周期」） |
| host 半 | `src/remote/wsl.ts` | `wsl.exe` 传输层（`-d <发行版>` / `-u <账号>`、脚本走 stdin 的 `bash -l -s`、`WSL_UTF8` 与 UTF-16LE 兜底解码）、发行版列表解析、端口探测脚本、启动失败分类 |
| client 半 | `src/client/index.ts` | 探测 `window.dshDesktop.browser`（protocol version 1）；缺失则完全惰性 |
| client 半 | `src/client/tabs.ts` | 标签条几何、标签与连接状态、切换与增删改、持久化、连接日志轮询、标签操作菜单的接线 |
| client 半 | `src/client/tab-menu.ts` | 标签操作下拉菜单：刷新/重启/关闭/断开四项（各带图标）、定位与视口夹取、键盘导航、失焦/滚动/Esc 关闭 |
| 双壳共享 | `src/client/ui/connection-list.js` | `+` 面板：搜索框、可折叠的「已配置」「SSH 主机」「WSL 主机」三组、行内编辑/删除（无 import 纯 DOM 工厂） |
| 双壳共享 | `src/client/ui/connection-settings.js` | 右侧启动参数面板：账号、工作路径、启动命令、两个内置预设、确认/取消（无 import 纯 DOM 工厂） |
| client 半 | `src/client/api.ts` | 宿主 API 客户端（读写 `{ tabs, connections }`、连接状态、`up`/`down`、SSH 与 WSL 主机） |
| client 半 | `src/client/types.ts` | client 半共享的 `DesktopTab`、`SavedConnection`、`ConnectionStatus`、`SshHost`、`WslHost` |
| client 半 | `src/client/view.ts` | 远端视图层：按标签各自保留的 guest（切走只隐藏）、占位页、状态行、连接日志、租约与 webview 生命周期 |
| client 半 | `src/client/view-contract.ts` | 两种视图实现共享的 `RemoteView` / `RemoteTarget` 接口与层、surface、状态行、日志的 DOM 标记 |
| client 半 | `src/client/native-view.ts` | 主进程 `WebContentsView` 视图层：占位容器、bounds 上报、前后台切换、标题与销毁；持久分区由主进程持有；订阅 `dsh-tabs:notify` / `dsh-tabs:context-menu` 复用通知重放与图片菜单，经 `dsh-tabs:execute` 在视图内取图 |
| client 半 | `src/client/guest-storage.ts` | 远端标签 `localStorage` 快照：在 guest 的 origin 内读取、写回缺失键、256 KiB 上限、scheme + host 校验与快照删除 |
| client 半 | `src/client/window-title.ts` | 窗口标题层：激活的远程页面上报标题时接管主文档 `document.title`，切回本机/连接中/失败时恢复本机标题，接管期间被 harness 改写的本机标题会被记录并立即写回 |
| client 半 | `src/client/webview-host.ts` | 远端 guest 的求值面（`executeJavaScript`），视图层与通知转接共用 |
| client 半 | `src/client/notify-relay.ts` | 远端通知转接：向 guest 注入 Notification shim、取回队列并在应用文档重放 |
| client 半 | `src/client/clipboard-relay.ts` | 远端剪贴板回退：向 guest 注入 writeText 回退，异步写被拒或页面没有 Clipboard API 时走 `execCommand('copy')`；两条视图路径共用同一份脚本 |
| client 半 | `src/client/image-menu.ts` | 远端图片右键菜单：guest 取图脚本、data URL 写剪贴板、应用文档自绘菜单与生命周期 |
| client 半 | `src/client/styles.ts` | 自有的 `<style>`（`--dsw-*` token、`no-drag`、`z-index: 1100`/`900`） |

## 配置：`<DSH_HOME>/gui/desktop-tabs.json`

```json
{
  "tabs": [
    { "id": "local", "title": "本机" },
    { "id": "dev", "title": "测试机", "url": "http://127.0.0.1:19999/?token=<t>" },
    { "id": "dev2", "title": "测试机 2", "port": 19999, "tokenFile": "C:/Users/me/.dsh-gui-remote.token" },
    { "id": "ssh-WSL", "title": "WSL", "ssh": { "host": "WSL" } },
    { "id": "wsl-archlinux", "title": "archlinux", "wsl": { "distro": "archlinux" } }
  ],
  "connections": [
    { "id": "ssh-WSL", "title": "WSL", "type": "ssh", "ssh": { "host": "WSL" },
      "account": "chongfei", "workdir": "$HOME/dsh", "startCommand": "npm '@deepseek-ai/dsh' web" },
    { "id": "wsl-archlinux", "title": "archlinux", "type": "wsl",
      "wsl": { "distro": "archlinux", "port": 3080 }, "account": "chongfei" }
  ]
}
```

- `tabs` 是**当前打开的标签**；`connections` 是**已保存的连接**。关闭标签只移除标签，不删除
  连接，因此「已配置」里的连接可以随时重新打开。
- 连接条目：`id`、`title`、`type`（`ssh` 或 `wsl`）、`ssh` 或 `wsl`（由 `src/remote/**`
  解释）、可选 `account`（登录账号：SSH 走 `ssh -l`、WSL 走 `wsl.exe -u`）、可选 `workdir`
  （缺省表示远端 `$HOME`）、可选 `startCommand`（缺省表示远端默认命令）。空字符串视为未设置，
  不会写回文件。一个条目同时带 `ssh` 与 `wsl` 时按 SSH 处理。
- `wsl` 描述对象：`distro`（发行版名，空字符串表示默认发行版）、可选 `runtimeRoot`（默认
  `~/dsh-gui-home`）、`dshHome`、`dshBin`、`node`、`port`（**起始端口，默认 3080**，被占用
  时向上递增，见「WSL 远程连接」）。`ssh` 描述对象同前（`host`、`port` 等）。
- WSL 主机列表来自 `wsl.exe -l -v`，点选即建 `{ id: "wsl-<发行版>", title: <发行版>, type: "wsl",
  wsl: { distro: <发行版> } }`；SSH 主机列表同前，来自 `~/.ssh/config`。
- `url`：直接使用的远端地址（仅接受 http/https）。`port`（+ 可选 `tokenFile`，缺省
  `~/.dsh-gui-remote.token`）：宿主半读裸 token 后拼成 `http://127.0.0.1:<port>/?token=<token>`。
- 既无 `url`、也无 `port`、也无 `ssh` 的条目是本机视图；**恰好一个**本机标签始终排第一位。
- 文件缺失：只显示本机标签，不报错。文件解析失败、条目缺 `id`、重复 `id`：报一次警告（每个
  宿主进程每个不同问题只报一次）。`port` 标签的 token 文件缺失或格式不符时该标签被隐藏。
- 读取发生在每次请求；`PUT` 会整体替换两个列表。请求体缺少 `connections` 时**保留**文件中
  已保存的连接（旧版只发 `tabs` 的调用方不会清空它们），显式传 `connections: []` 才会清空。

## 路由

| 方法 | 路径 | 用途 |
|---|---|---|
| `GET`/`HEAD` | `/desktop-tabs/api/tabs` | 返回 `{ tabs, connections }` |
| `PUT` | `/desktop-tabs/api/tabs` | 以 `{ tabs, connections }` 原子替换配置文件，成功返回新列表 |
| `POST` | `/desktop-tabs/api/connections/<id>/up` | 建立该连接，返回 `{ url }` |
| `POST` | `/desktop-tabs/api/connections/<id>/down` | 断开并回收该连接（只断本地侧） |
| `POST` | `/desktop-tabs/api/connections/<id>/restart` | 关闭由本应用管理的 dsh 进程后重新拉起，返回 `{ url }` |
| `POST` | `/desktop-tabs/api/connections/<id>/shutdown` | 关闭远端 dsh 与 tmux 会话（仅 `ssh`/`wsl` 连接），不重新拉起 |
| `GET` | `/desktop-tabs/api/connections` | 各连接的 `state`/`url`/`error` 与 `log` |
| `GET` | `/desktop-tabs/api/ssh-hosts` | `~/.ssh/config` 中可导入的 Host |
| `GET` | `/desktop-tabs/api/wsl-hosts` | `wsl.exe -l -v` 报告的 WSL 发行版（`{ hosts: [{ name, state?, version?, default? }] }`）；WSL 不可用时仍返回 200 + 空列表 + `error` |

全部路由只在 `webServer.host === '127.0.0.1'` 时注册，并带最小同源栅栏。`PUT` 会校验提交
内容（形如 `{ "tabs": [...] }`、非空且唯一的 `id`、http/https `url`、对象 `ssh`/`wsl`、
可选非空 `account`、端口范围、可选 `workdir`/`startCommand`、最多各 64 项、请求体上限
256 KiB），不合法时返回 400/413 与 `{ error }`，文件保持原样。

宿主半把与 `GET /api/tabs` 相同的 `{ tabs, connections }` 交给 `registerRemoteConnections`
的 `tabs` 回调：连接管理器按 id 取行，`connections` 的字段优先，因此保存的 `workdir`、
`startCommand` 与 `account` 会被远端启动使用。

## 交互

- 标签行是**一个控件**：外层容器承担整行的 hover/激活背景（`--dsw-alias-interactive-bg-hover`
  等与标题栏菜单一致的 token），内部的文本按钮、`⋯` 与 `✕` 都没有自己的背景（`⋯`/`✕` 只在
  自身 hover 时改颜色）。文本按钮保留 `aria-pressed` 与 `aria-label` 语义、`⋯`/`✕` 带
  `aria-label`，键盘仍可分别聚焦；点文本激活标签，点 `⋯` 打开标签操作菜单，点 `✕` 关闭该标签
  （`stopPropagation`，不触发激活）。
- **标签操作菜单**：`⋯` 在行尾弹出四项：`⟳` **刷新**、`⟲` **重启**、`⏻` **关闭**、`✕` **断开**。**刷新**
  卸载该标签当前内容并重新建立连接；**重启**关闭由本应用管理的 dsh 进程后重新拉起；**关闭**
  关闭远端 dsh 与 `dsh-gui` tmux 会话后关闭该标签页；**断开**
  关闭该标签页（与 `✕` 相同，只断本地侧）。菜单是应用文档里的 fixed 弹层，优先贴在触发器
  下方，空间不足时翻到上方，并在视口内夹取；`Esc`、菜单外按下指针、窗口
  `blur`/`resize`/`scroll` 都关闭，`↑`/`↓`、`Home`/`End` 在可用项间移动焦点，关闭后 `Esc`
  把焦点交还触发器。`url` 标签没有由本应用管理的进程，「重启」与「关闭」显示为禁用并说明原因；
  `remote`（ds-harness-remote）连接没有远端 tmux 会话，「关闭」同样禁用并说明原因。
- **只有前台标签固定显示 `⋯` 与 `✕`**；非前台标签在悬停或键盘聚焦（`focus-within`）时显示，
  菜单打开期间该行也保持显示。按钮组用 `visibility` 隐藏而不是 `display: none`，所以出现时
  标签宽度不跳变，隐藏时也不进入 tab 序。
- 切换标签只切换可见的 surface：旧标签的 webview **不销毁、不重新导航**，切回时原样露出，
  文档状态、滚动位置与在页任务都保留；关闭标签（`✕`）才卸载它的 guest 并 `down` 它的连接。
  本机标签隐藏整层，其他标签的 guest 仍在后台运行。
- **窗口标题跟随活跃远程标签页自身的 `document.title`**（harness 的 DocumentTitle，形如
  `会话标题 — 产品标题`）：desktop 主窗口标题默认跟随主文档 `document.title`，而远程 guest
  的页面标题不会影响主文档，所以由视图层接管。首个远程标题到达时采样当时的本机标题并开始
  监听主文档标题改动，再把窗口标题写成远程标题；接管期间 harness 改写本机标题会被**记录为
  最新本机标题并立即写回远程标题**。切到本机标签、切到一个还没上报标题的标签（连接中/失败）、
  刷新/重启/关闭活跃标签、隐藏或 dispose 时恢复最新本机标题。空/纯空白标题视为本机标题，不接管。
- **刷新**（`ssh`/`wsl` 标签）先 `down`（只断开本机隧道与 `wsl.exe`，远端 tmux 里的后端不动）
  再走一次正常的 `up` 流程，占位页与连接日志照常显示；`remote` 标签先停本机子后端再重新启动；
  `url` 标签没有连接，卸载后重新加载同一地址即可。**重启**（`ssh`/`wsl` 标签）在本地清理后
  对远端执行 `tmux kill-session -t dsh-gui`，再走正常 `up` 拉起新进程；`remote` 标签停止
  本机子后端后重新 spawn。**关闭**（`ssh`/`wsl` 标签）同样在本地清理后对远端执行
  `tmux kill-session -t dsh-gui`，但不再拉起；成功后关闭该标签页，失败时保留标签并显示原因；
  `remote` 标签没有远端 tmux 会话，「关闭」禁用。`down`/`dispose` 只断本地侧，
  重启与关闭会向远端发送停止命令。连接正在进行中的标签忽略刷新/重启/关闭，以免中断刚建立的
  会话；刷新与重启不写配置，关闭成功后移除该标签并持久化，连接条目仍然保留。
- 标签条右侧的 `+` 打开面板：**搜索框**对「已配置」「SSH 主机」「WSL 主机」三组做大小写
  不敏感的模糊筛选（子序列匹配连接的类型前缀/`title`/`id`/`ssh.host`/`wsl.distro`/`account`，
  SSH 主机的 `alias`/`HostName`/`User`，以及 WSL 发行版的名称/状态/版本），每次输入即刷新；
  无匹配显示空提示。
- 三组标题可点击折叠/展开（`▾`/`▸`，标题带 `已显示/总数`），折叠状态只存在内存。
- 「已配置」行文本带**连接方式前缀**：`SSH - 连接名` / `WSL - 连接名`，悬停 `title` 附详情
  （SSH 主机或 WSL 发行版、账号）。行悬停（或键盘聚焦）时在行尾显示两个字形按钮
  **`✎`（编辑）** 与 **`✕`（删除）**，两者都以中文 `title` 与 `aria-label` 标注：`✎` 打开右侧
  启动参数面板并预填，`✕` 删除该连接（其标签若打开则一并关闭并 `down`）。行本身点击即
  打开/激活该标签。
- 「WSL 主机」组每行是一个发行版名，`title` 形如 `WSL 发行版 archlinux（运行中，版本 2，默认）`，
  点击即新建 WSL 连接并打开右侧启动参数面板；空列表提示「没有可用的 WSL 发行版」。
- 右侧面板含**账号**（占位按连接方式区分：`SSH 用户名（留空用 ssh config）` /
  `WSL 用户名（留空用默认用户）`）、**工作路径**（占位 `/srv/dsh 或 $HOME/dsh`，留空即远端
  `$HOME`）与**启动命令**（留空即远端默认命令），`▾` 展开两个内置预设
  `npm '@deepseek-ai/dsh' web` 与 `npm run harness`，命中当前值时显示 `✓`；标题为
  `新建/编辑 SSH|WSL 连接`。**确认**保存连接并打开（或先 `down` 再重连）标签，**取消**关闭面板。
- 面板会自动隐藏：点击两个面板之外的任何区域（含标签条与应用其它区域）或按 `Esc` 都关闭两个
  面板；配置面板**确认成功**、以及点「已配置」行开始打开连接后，两个面板一并关闭。失败时面板
  保留并显示原因。
- 激活一个 `ssh`/`wsl` 且尚无地址的标签时，视图层**立刻**切到该标签自己的空白占位页（其他
  标签的 guest 只是隐藏，仍在运行）。整层 `position: fixed` + `var(--dsw-alias-bg-base)` 覆盖
  标题栏以下的内容区，底下原生 UI 完全不可见；状态行显示当前步骤，日志区自带背景与内边距，
  按 500 ms 轮询连接日志并自动滚到底部；成功后用 webview 替换占位页，失败时保留日志、在状态
  行与标签上显示失败原因。
- 每次增删改后把两个列表 `PUT` 回宿主半；连接相关的操作都先落盘再发起（`up` 从配置文件读取
  连接设置）。本机标签始终保留且第一位。

## 自建 WebContentsView 视图层（桌面壳）

桌面壳可以在主进程为每个远端标签创建一个 `WebContentsView`，渲染页只上报地址、bounds 与
可见性。browser 半探测 `window.dshDesktop.tabViews`（协议版本 1）：存在时由
`src/client/native-view.ts` 驱动原生视图，不存在时维持「租约 + `<webview>`」实现
（`src/client/view.ts`）。普通 `dsh web` 页面没有 `window.dshDesktop`，browser 半本就不
挂载，因此不受影响。

- **IPC 契约**：`dsh-tabs:create`（`{ tabId, url, notifyShim? }` → `{ ok, error? }`）、
  `dsh-tabs:setBounds`（`{ tabId, bounds }`，页面 CSS 像素）、`dsh-tabs:show`、
  `dsh-tabs:hide`、`dsh-tabs:destroy`、`dsh-tabs:focus`（`tabId`）、
  `dsh-tabs:execute`（`{ tabId, code }` → 脚本结果），以及主进程到页面的
  `dsh-tabs:title`（`{ tabId, title }`）、`dsh-tabs:notify`（`{ tabId, payload }`）、
  `dsh-tabs:context-menu`（`{ tabId, params, x, y }`）。preload 把它们暴露为
  `window.dshDesktop.tabViews`；`onTitle` / `onNotify` / `onContextMenu` 返回退订函数，
  且只对主框架暴露。
- **分区与存储**：每个标签的分区名是 `persist:dsh-tabs-<sha256(tabId)>`，cookie、
  localStorage、IndexedDB 与 HTTP 缓存跨应用重启保留；native 路径不接
  `guest-storage.ts` 的 localStorage 快照。本地隧道端口由连接 id 稳定推导（见
  「远程连接生命周期（tmux 长期存活）」），SSH 标签的 `http://127.0.0.1:<端口>`
  origin 跨重启不变，持久分区里的 localStorage 才能在重启后直接读到。销毁视图时依次
  `removeChildView`、`webContents.close()`、`flushStorageData()`，分区数据保留。
- **布局**：bounds 取每个标签占位容器的 `getBoundingClientRect()`（页面 CSS 像素），主进程
  用主窗口 `webContents.getZoomFactor()` 换算成窗口内容坐标后 `view.setBounds`。只有前台
  标签的视图挂到窗口；后台标签的视图保留但会 `removeChildView`，文档继续运行。系统标题条
  区域由占位容器的 `padding-top` 让出，视图不覆盖标题条。
- **隐藏期间静音与可选冻结**：视图被 `hide` 摘除后立刻 `setAudioMuted(true)`，重新 `show`
  时恢复 `false`，后台标签不会继续出声。设置 `DSH_TABS_VIEW_FREEZE=1` 时，隐藏 500 ms 后
  主进程用调试器把该视图的页面生命周期置为 `frozen`，显示前恢复 `active` 并解冻；切换标签
  同样走 `hide`，所以该开关开启时后台标签也会被冻结，代价是冻结期间该标签的通知、流式输出
  与 IM 消息延迟到切回后才出现（默认关闭，行为与只加静音时一致）。
- **跨应用后台降频**：显示中的视图会关闭 Chromium 的节流，因此窗口最小化或隐藏时，主进程
  在 200 ms 防抖后把当前挂载视图的 `backgroundThrottling` 恢复为默认值，由 Chromium 按窗口
  可见性自动降频（被其它窗口遮挡的判定沿用 Chromium 自身的可见性/遮挡传播）；窗口恢复可见
  时先做一次 `setBackgroundThrottling(true) → false` 跳变并重新 `focus()`，保证视图重新
  `WasShown` 并重绘。失焦但仍可见的窗口不降频，窗口事件也不会触碰已 `hide` 的标签。
  `DSH_TABS_VIEW_FREEZE` 的冻结仍只由 `hide` 触发，窗口最小化/隐藏不会冻结页面。
- **安全**：视图会话以 `browser-guests.ts:141-154` 为基线：拒绝权限与设备权限、拒绝显示
  媒体、禁止下载、只放行 http(s)/ws(s)、拒绝带凭据的 URL。唯一例外是剪贴板：
  `clipboard-sanitized-write` 与 `clipboard-read` 只对**该标签自己的加载 origin** 放行，
  视图导航到其他 origin 后立即失效，其余权限（含 `notifications`）仍全部拒绝。本机 Host
  限制按主窗口 URL 尽力而为，主窗口加载 `dsh-app://app/` 时拿不到端口，只保留协议与凭据
  限制。新窗口、子框架托管与登录挑战一律拒绝。
- **标题**：主进程把视图的 `page-title-updated` 转发给页面；激活标签收到标题后复用
  `window-title.ts` 接管窗口标题。
- **启用方式**：主进程模块 `desktop/tabs-view/main.mjs` 由构建期补丁在
  `createMainWindow()` 之后导入并调用 `installTabsViews(window, shortcuts)`：第二个参数是
  主进程 `keyboard` 模块的输入适配器（见下节「native 视图的转接与输入路由」）。模块按
  `DSH_TABS_VIEW_MODULE`（开发期覆盖，`npm run desktop` 会指向检出里的最新副本）或
  `resources/dsh-gui-tabs/main.mjs`（`build:desktop` 落位进应用包的副本）解析，因此直接
  双击 `DeepSeek Harness.exe` 也能注册 `dsh-tabs:*`。客户端在挂载标签栏前用一次无副作用
  的 `setBounds`（未知 tab id）探测 handler 是否安装（`bridge.ts` 的 `tabViewsAnswering()`）：
  探测失败时整个标签栏挂载到 leased `<webview>` 层，与没有 native 层的外壳行为一致，
  不再出现失败占位。
- **未实现**：删除标签时的分区清理。

## native 视图的转接与输入路由

`window.dshDesktop.tabViews` 路径没有 `<webview>` 元素可挂 `context-menu` 监听、注入
页面脚本或调用 `executeJavaScript`，所以四类能力的主进程侧都在
`desktop/tabs-view/main.mjs`，client 侧在 `src/client/native-view.ts`：

- **通知**：`create` 请求带上 `notify-relay.ts` 的 `NOTIFY_SHIM_SOURCE`；主进程在每个
  `dom-ready` 先注入 `window.__dshNotifyTransport`，再注入 shim。shim 的权限面与
  `<webview>` 路径相同（`Notification.permission` 与 `requestPermission()` 都报
  `granted`），但构造通知时改走 transport：一行带 `__DSH_TABS_NOTIFY__:` 标记的
  `console.log`。主进程监听视图的 `console-message`，校验并重建载荷（标题 ≤ 512 字符，
  正文 ≤ 4 KiB，单条 JSON ≤ 8 KiB）后经 `dsh-tabs:notify` 送给渲染页；渲染页复用
  `playRemoteNotification`，用应用文档自身的 `Notification` 产生真实系统通知，点击聚焦
  应用窗口。视图会话仍拒绝 `notifications`，shim 报出的授权状态是仿真值。
- **剪贴板**：视图分区放开 `clipboard-sanitized-write` 与 `clipboard-read`，且请求
  origin 必须等于该标签的加载 origin；所有其他权限、设备权限与下载照旧拒绝，导航到别的
  origin 后授权立即失效。放行只覆盖权限判定：异步写还要求 Chromium 确认发起文档聚焦，
  `navigator.clipboard` 在不安全上下文里则完全不存在，而账号登录弹窗（「复制登录链接」）
  这类控件没有自己的回退。因此 `create` 请求同时携带 `CLIPBOARD_SHIM_SOURCE`，主进程在
  每个 `dom-ready` 注入，给 `writeText` 补 `execCommand('copy')` 回退（没有 Clipboard API
  时直接安装这唯一的写路径），与 `<webview>` 路径是同一份脚本。本路径**多**放开了
  `clipboard-read`，这是验收要求读回剪贴板的唯一能力扩展；授权按 origin 收窄则比
  `<webview>` 路径（shim 对 guest 任意文档都生效）更严。
- **图片右键菜单**：主进程监听视图的 `context-menu`，只转发 `mediaType === 'image'`；
  点击点按主窗口 `getZoomFactor()` 从视图 CSS 像素换算回渲染页 CSS 像素，经
  `dsh-tabs:context-menu`（`{ tabId, params, x, y }`）送给渲染页。渲染页用同一个
  `createImageContextMenu` 画菜单；点「复制图片」时经 `dsh-tabs:execute` 在视图里执行
  `image-menu.ts` 的既有取图脚本（与 `<webview>.executeJavaScript` 等价），由应用文档
  写剪贴板。子视图合成在应用文档之上，菜单若压在视图下面会被挡住，因此菜单打开时先
  `dsh-tabs:hide` 卸下被覆盖的视图，关闭时重新 `dsh-tabs:show` 并经 `dsh-tabs:focus`
  把焦点交还当前标签的视图。
- **文本 / 可编辑 / 终端右键菜单**：同一个 `context-menu` 监听在主进程弹原生菜单；原生菜单
  是 OS 层弹窗，位于所有 web 内容之上，所以这几种菜单**不需要**卸下视图。判定顺序与矩阵：

  | 命中条件 | 菜单 | 复制/编辑动作 |
  |---|---|---|
  | `params.mediaType === 'image'` | 应用文档自绘「复制图片」（保持原行为） | 渲染页取图并写剪贴板 |
  | `params.selectionText` 非空 | 原生「复制」 | `webContents.copy()`（显式绑定本视图，不依赖窗口焦点） |
  | `params.isEditable` | 原生「剪切 / 复制 / 粘贴 / 全选」 | `webContents.cut/copy/paste/selectAll()`，按 `editFlags` 置灰 |
  | 点击点落在 `.xterm` 内且探测到选区 | 原生「复制」 | 菜单项直接 `clipboard.writeText(选中文本)` |
  | 其他 | 不弹菜单（与 `<webview>` 路径一致） | — |

  xterm 5/6 的选区是自绘的，`window.getSelection()` 通常为空；部分 Electron/xterm 组合仍会把
  终端选区带进 `params.selectionText`（本机 Electron 44.11.5 + xterm 6 实测如此），此时走上面
  的「复制」分支，`webContents.copy()` 由 xterm 在 `.xterm` 上注册的 `copy` 监听处理。若拿不到
  `selectionText`，主进程在点击点命中的 `.xterm` 元素上派发一次不冒泡的合成 `copy` 事件，读回
  xterm 自己写进 `clipboardData` 的选区后才弹「复制」，菜单项直接写系统剪贴板。点击点不在终端里
  时不做探测，避免页面上别处的旧选区误弹。结果是普通文本选区走 Chromium 的原生复制，终端选区
  走同一份选中文本写系统剪贴板。
- **应用文档浮层的遮挡**：子视图合成在应用文档之上，标签条的下拉菜单、`+` 连接面板与连接
  设置面板都会从标题条伸进内容区，被视图盖住。视图层的 `RemoteView` 因此提供
  `suspend(id)` / `resume(id)`：`tabs.ts` 用一个具名集合记录所有打开中的应用文档浮层，第一个
  浮层打开时 suspend、最后一个关闭时 resume（重叠浮层只跨一次边界）；native 实现把 suspend
  当作状态标记（重复调用不会重复卸下），resume 时按**当前活跃标签**重新 `dsh-tabs:show` 并
  `dsh-tabs:focus`，不会把视图挂到浮层所属的旧标签上。浮层打开期间切换标签只更新活跃标签，
  视图保持卸下，resume 时挂载切换后的标签。`<webview>` 实现是 no-op：自绘浮层本来就在 guest
  之上。图片菜单的卸下/恢复与浮层门共用这条恢复路径，两者同时占用时以最后关闭者为准。
- **桌面快捷键输入路由**：构建期补丁给 `keyboard.ts` 增加
  `attachNativeGuest(window, guest, name)`，内部仍走 `attachInput`：在视图的
  `before-input-event` 上按现有绑定集合匹配，命中应用级快捷键时 `preventDefault()` 并以
  `kind: 'keyboard'` 转给渲染页的 `installNativeKeyboard`；未命中的按键原样进入远端页面。
  视图创建时安装、销毁时调用返回的 disposer；`main.ts` 把 `shortcuts` 对象作为
  `installTabsViews` 的第二个参数传入。没有为 native 视图另造绑定表或第二套按键语义。
  限制：转发按主框架上下文分发，命令看到的 `target` 是应用文档当前焦点而非远端页内元素；
  固定键（如 `Esc`）不进入 `attachInput` 的绑定集合，仍由远端页面自己处理。

验证方式：`desktop/tabs-view/main.mjs` 是运行时按 `DSH_TABS_VIEW_MODULE` 动态导入的 `.mjs`，
不在插件的 TypeScript 测试范围内，也没有测试运行器；它的改动以静态审查加实机验证（主进程
inspector 驱动、原生菜单截图、`clipboard.readText()` 回读）为准。客户端一侧的浮层门、
`suspend`/`resume` 状态标记、切换标签与 dispose 清理由 `tests/native-view.spec.ts` 覆盖。

## 远端权限转接（通知 / 剪贴板）

桌面外壳的租约 guest 会话拒绝一切权限（`deepseek-harness/apps/desktop/src/browser-guests.ts`
的 `configureSession`），远端页面的 `Notification.requestPermission()` 因此直接得到
`denied`、`new Notification(...)` 不产生任何界面，`navigator.clipboard.writeText()` 也以
`NotAllowedError` 拒绝。会话是主进程概念，插件在应用文档的渲染进程里没有改写入点，所以
转接发生在页面层（每次 `dom-ready` 注入、无 preload 可用，见「已知限制」）：

- **通知**：注入 `NOTIFY_SHIM_SOURCE`，把 `Notification.permission` 报成 `granted`、
  `requestPermission()` 解析 `granted`、`navigator.permissions.query({ name: 'notifications' })`
  报 `granted`；`new Notification(title, options)` 不再创建被拒的浏览器通知，而把载荷（标题、
  正文、按 guest 源绝对化后的图标、`tag`、`requireInteraction`、`silent`、可 JSON 序列化的
  `data`）推进 `window.__dshNotifyRelay` 队列。
- **剪贴板**：注入 `CLIPBOARD_SHIM_SOURCE`，把 `navigator.clipboard.writeText` 包一层——先试
  原生异步写，被拒时改用 `document.execCommand('copy')`（带用户手势与选区的旧式复制不走会话
  权限检查）；两种路径都不行才拒绝。页面没有 Clipboard API（不安全上下文，或只剩一个被削掉的
  Clipboard 对象）时直接安装 execCommand 写路径。账号登录弹窗的「复制登录链接」只调用异步
  API，本身没有回退。
- 视图层在 guest 存活期间按 1 s `executeJavaScript` 读取并清空通知队列（`<webview>` 在这条
  Electron 线上不暴露 `contentWindow`/`postMessage`，且 guest 被外壳剥掉全部
  `webPreferences`、无法挂 preload，求值取回是唯一稳定通道）；应用文档用自身的 `Notification`
  重放每条载荷（应用会话放行通知权限），得到真实系统通知，点通知聚焦应用窗口并关闭它。
- 可见标签的 guest 在挂载或重新显示时调用 `webview.focus()`，覆盖「刚切到标签还未点击」的
  聚焦缺口（聚焦也是复制按钮失效的成因之一）；后台完成的标签只挂载不抢焦点。

验证：连上远端标签后，在该 guest 内触发一次通知（如任务完成后 dsh-pet 的 toast，或在
devtools 里执行 `window.__dshNotifyRelay.test()`），应用未聚焦时应出现系统通知；点击代码块
复制按钮后，在应用文档或任意编辑器粘贴应得到代码块内容。

## 远端图片右键菜单（复制图片）

Electron 不为 `<webview>` guest 提供默认右键菜单（desktop 主进程只处理主窗口的可编辑控件与
选区文本），所以远端会话里打开会话大图预览后右键没有任何菜单。应用文档的渲染进程能拿到 guest
的 `context-menu` 事件，菜单与剪贴板写入都在这里完成：

- **菜单**：`view.ts` 给每个 guest 监听 `context-menu`；`params.mediaType === 'image'` 时用
  guest 的 `getBoundingClientRect().left/top + params.x/y` 作为视口坐标，在应用文档里显示一个
  `role="menu"` 的自绘菜单（唯一菜单项「复制图片」；打开时聚焦菜单项并夹取进窗口内）。再次
  右键重开；`Esc`、菜单外 `pointerdown`、窗口 `blur`/`resize`/`scroll`、切换/隐藏/刷新/关闭
  标签、图层 dispose 都会关闭菜单。关闭后焦点交还当前 guest；被替换（generation 失效）的
  guest 不再弹菜单。
- **取图**：打开菜单时向 guest 求值取图脚本（`webview.executeJavaScript`，与通知/剪贴板转接
  同一通道）：`document.elementFromPoint(x, y)` 向上找 `IMG`，找不到再按 `currentSrc/src`
  匹配 `document.images`；canvas 按 `naturalWidth`/`naturalHeight` 绘制后
  `toDataURL('image/png')`。canvas 被污染（`toDataURL` 抛错）或找不到元素时，用
  `fetch(srcURL, { credentials: 'include' })` 取回 blob，经 `Image` + canvas 重编码为 PNG。
  只有 `data:image/png;base64,` 前缀的结果会被接受。
- **为什么在应用文档写剪贴板**：guest 会话拒绝一切权限（`navigator.clipboard.write` 被拒，也
  没有可用 preload），不能直接写图；应用文档是 `dsh-app://app`（secure context），其 session
  放行非媒体权限，且点击菜单项本身给应用文档焦点与用户激活。写入把 guest 返回的 data URL 用
  `fetch(dataUrl)` 转成 Blob，再 `new ClipboardItem({ 'image/png': blob })` 交给
  `navigator.clipboard.write`。放在应用文档也让写入不必与 guest 的权限检查对抗。
- **失败文案**：guest 没取到图（元素找不到、取图被拒、返回非 PNG）时菜单项显示
  「无法读取图片」并禁用；应用文档写入失败（无 `ClipboardItem`、解码失败、权限拒绝）时显示
  「复制失败，请重试」，1.5 s 后恢复为可重试的「复制图片」。

验证：连上远端标签、打开会话里的大图预览后右键图片，菜单应只有「复制图片」；点击后可在任意
编辑器粘贴出该图。`tests/image-menu.spec.ts` 用 Node 直跑的 fake DOM 覆盖定位、取图、复制、
失败与关闭路径。

## 远程标签的客户端存储（localStorage）

桌面外壳给每个远端标签的 `<webview>` 分配**进程内**的存储分区（`deepseek-harness/apps/desktop/src/browser-guests.ts` 的 `dsh-sidebar-browser-${randomUUID()}`，不带 `persist:` 前缀），并剥掉渲染进程传入的 webview preferences 后强写该分区。分区不是插件可以从渲染进程改写的对象，所以远端页面的 `localStorage` 与应用进程同生命周期，应用重启后即消失。视图层因此自己搬运 guest 的 `localStorage`，通道与通知、剪贴板转接相同：在 guest 自己的 origin 内用 `webview.executeJavaScript` 读写。

本节只描述 `<webview>` 路径；native 视图路径（`window.dshDesktop.tabViews`）使用 `persist:` 分区，不需要也不读取该快照。

- **快照**：插件 client 半运行在稳定 origin `dsh-app://app`，把每个标签的 guest `localStorage` 快照保存在自己的 `localStorage` 中，键为 `dsh.desktop-tabs.guest-storage.v1:<tabId>`，值为 `{ origin, entries, updatedAt }`。`origin` 是快照时 guest 的完整 `location.origin`，用于诊断；恢复时只比较其中的 scheme 与 hostname，本地端口允许变化。
- **保存**：目标文档 `did-stop-loading` 且 guest 空闲时，在 guest 内读出全部 `localStorage` 键值并写回快照；已就绪的 guest 另外每 2 s（`GUEST_STORAGE_SAVE_INTERVAL_MS`）保存一次，并在拆除 guest 之前（关闭标签、刷新、重启）做一次带 800 ms 上限（`GUEST_STORAGE_FLUSH_TIMEOUT_MS`）的冲存。单个快照上限为 256 KiB（UTF-8 序列化后的字节数），超限时不写入、保留已有快照并返回一条诊断；`executeJavaScript` 在导航中或 guest 已销毁时失败，一律静默放弃。
- **恢复**：目标文档第一次 `dom-ready` 后，比对快照与 guest 当前 `localStorage`，只写回 guest 缺失的键（已有键保持原值），随后调用一次 `webview.reload()`，让页面脚本读到恢复后的值。写回前先在 guest 的 `sessionStorage` 写入标记 `__dshDesktopTabsGuestStorageRestored`；同一次文档生命周期里的 reload 再次触发 `dom-ready` 时看到标记即跳过，因此最多重载一次。guest 的 scheme 或 hostname 与快照不同时（换了目标）不写入，只返回诊断；只有本地端口不同时仍恢复——WSL 转发的本地端口可能随端口扫描变化，SSH 隧道端口已按连接 id 稳定（见「远程连接生命周期（tmux 长期存活）」）。
- **删除**：关闭标签（`✕`、菜单「断开」或「关闭」）或删除其连接时删除该标签的快照；切换标签、隐藏图层、刷新、重启与 dispose 都保留快照。
- **代价**：首次恢复可能多一次页面重载；快照包含远端页面的全部 `localStorage`，其中可能有页面自己保存的 token 一类数据；周期保存意味着进程在两次保存之间被杀时最多丢失 2 s 内的写入，拆除前冲存覆盖「改完设置立刻重启」，但冲存失败或应用被强杀时仍可能丢最后一次写入；快照只按标签 id 保存，scheme 或 host 改变时旧快照不会被迁移，下一次保存会用新目标的 guest 状态覆盖它。

## 凭据

本插件不读取任何凭据：不调用 `/remote-api/creds.read`，不读 `<DSH_HOME>\gui\credentials\`，
不读 `.credentials.yaml`，也不解析 `~/.ssh/config` 的 `IdentityFile`。认证一律交给 `ssh`
自身（`~/.ssh/config` + ssh-agent + key）。日志与错误文案在渲染前再把 `token=` 值替换为
`***`，作为远端半已做脱敏之外的第二层保护。

## 依赖的 service / slot

- host 半：`inject: ['webServer']`（仅注册路由，不消费其它服务）。
- client 半：`inject: []`；不注册任何 slot，只在标题栏带内挂自有 DOM。桌面壳的
  `window.dshDesktop.browser` 通过特征探测读取，不进入 cordis `inject`，因此普通
  DSH 环境下插件依旧能加载。

## 已知限制

- `web` profile 只启用 host 半：标签条、`+` 面板、设置面板与远端视图都只在 desktop 壳出现，
  普通 `dsh web` 页面不会被改动；Tauri 壳自己承载对话框与标签。
- SSH 认证只有 `BatchMode=yes` 一条路：密码、上传密钥、`ssh.config` 之外的凭据来源都不可用，
  远端必须配好 `~/.ssh/config` / ssh-agent / 免口令密钥；Windows 需系统 OpenSSH 的 `ssh.exe`。
- 两个外壳共享 `connections`，不共享打开标签：`desktop-tabs.json` 的 `tabs` 是 desktop 的
  标签列表，Tauri 只读它做保留式回写，Tauri 自己的标签仍存在它自己的 `localStorage`。
- 租约通道与 `webviewTag` 是上游内部实现，没有对外契约；desktop 升级可能改变行为。
- `window.dshDesktop.tabViews` 存在时，远端与 `url` 标签全部走主进程视图，不再申请租约；
  两类视图的中继与输入路由都可用（见「native 视图的转接与输入路由」），实现载体不同：
  `<webview>` 路径靠页面层 shim 与元素事件，native 路径靠主进程 IPC、视图会话权限与
  主进程注入的同一份页面层 shim（通知、剪贴板）。
- native 路径的剪贴板读权限比 `<webview>` 路径宽：视图加载 origin 上的页面可以用
  `navigator.clipboard.readText()` 读系统剪贴板（`<webview>` 路径只能写）。授权按 origin
  收窄，页面导航到其他 origin 后失效；这是验收要求读回剪贴板的唯一能力扩展。
- 两条路径的通知与剪贴板 shim 都最早在 `dom-ready` 生效：页面在首个文档的早期脚本里就构造
  通知、或缓存了 `Notification` / `navigator.clipboard.writeText` 引用时仍会走旧分支。
  通知 shim 报出的 `granted` 是仿真授权状态，没有经过真实权限询问。
- native 路径的快捷键转发以主框架上下文分发：命中应用级快捷键时执行的是应用文档里的命令，
  命令看到的 `target` 是应用文档当前焦点，不是远端页内的元素；固定键（如 `Esc`）不在
  `attachInput` 的绑定集合里，仍由远端页面处理。远端页面自己注册的页内快捷键（如
  `Ctrl+F`）不受影响，因为未命中的应用按键会原样进入视图。
- 主进程视图的持久分区在删除标签时不清理，`<userData>/Partitions/dsh-tabs-<sha256(tabId)>`
  保留到手动删除；`DSH_TABS_VIEW_MODULE` 未设置时 `create` 被拒绝，标签显示失败占位。
- `<webview>` 路径的远端标签 partition 由外壳随机生成且无 `persist:` 前缀：同一标签 id
  在**同一次应用进程内**重建可复用 cookie（免重复认证），但应用重启后丢失，需要重新建立
  连接；页面 `localStorage` 由视图层快照跨重启恢复（见「远程标签的客户端存储
  （localStorage）」）。native 路径的持久分区没有这个问题。
- 指向本机 Host 的地址会被外壳拒绝（guest 白名单禁止应用自身的 authority），因此“本机”
  永远是主文档本身，不能做成 guest 标签。
- 只出现在 `tabs` 里、没有对应 `connections` 条目的旧式 `ssh`/`wsl` 标签仍可打开并连接，但不会
  出现在「已配置」组，也没有可编辑的启动参数（含账号）；`port`/`url` 标签不是连接，不参与该组。
- WSL 连接依赖 WSL2 的 localhost 转发（`.wslconfig` 的 `localhostForwarding` 默认开启）：
  关掉它、或镜像网络（mirrored）下防火墙拦截时，WSL 内端口在监听但 Windows 侧连不上，连接
  会以 `localhostForwarding` 提示失败。WSL1 发行版与「无 `ss`/`netstat` 的极简发行版」只能靠
  启动期 `EADDRINUSE` 兜底判定端口占用。
- WSL 连接要求发行版内有 `tmux`（与 SSH 远端相同）：缺失时错误文案给出安装提示；同一发行版
  的不同账号因 tmux 会话按用户隔离，各自维护自己的 `dsh-gui` 后端。
- 「重启」与「关闭」都会杀掉共享的 `dsh-gui` tmux 会话：同一远端主机/发行版上的其他标签（以及同时使用
  该后端的 Tauri 外壳或 `dsh-remote`）都会失去后端，需要各自刷新/重启才能接上新进程。重启
  不修改标签或连接配置；关闭成功后移除该标签，连接仍保留。
- `url`/`port` 标签只指向一个固定地址，没有由本插件管理的远端进程，菜单里的「重启」与「关闭」禁用；
  「刷新」只重新加载该地址。`remote`（ds-harness-remote）连接没有远端 tmux 会话，「关闭」也禁用。
- WSL 的 `<webview>` 地址是 `127.0.0.1:<端口>`，与桌面应用自身 Host 端口相同时会被外壳当作
  应用自身 authority 拒绝；端口扫描会跳过 Windows 本机已占用的端口，实际不会选中它。
- SSH 主机列表只解析 `Host`/`HostName`/`User`/`Port`，不跟随 `Include`，不展开通配符与取反
  模式；WSL 主机列表只解析 `wsl.exe -l -v` 的表格（旧版 wsl.exe 回退到 `-l -q`，此时没有
  状态/版本/默认标记）。`up` 失败后标签保留错误标记，直到下一次成功激活、刷新或重启。
- 常驻标签有成本：每个打开的远端标签都保留一个 guest（连同它的页面进程），内存与渲染开销
  随标签数增加，关闭标签才释放。切走的标签只是隐藏，其滚动位置、草稿等客户端视图状态保留
  （远端 dsh 与其任务一直不受影响，见「远程连接生命周期」）。
- 本机视图只隐藏 webview 层，不切换宿主 `main` 面板的 key（避免卸载宿主 conversation 面板）。
- 标签条只在 Windows 标题栏（`data-windows-menu` 存在）下出现；macOS/Linux 的 desktop
  外壳不渲染。
- `<webview>` 路径的远端 guest 不带 `data-sidebar-browser-frame` 标记，因此桌面外壳按
  DOM 元素校验的快捷键转发不会作用到它（普通键盘输入仍由焦点决定）；native 视图改由
  主进程 `before-input-event` 复用同一套绑定转发，见「native 视图的转接与输入路由」。
- 两条视图路径的通知/剪贴板转接都是页面层改写：shim 最早在 `dom-ready` 生效，早期就读走
  并缓存 `Notification.permission`、或把 `navigator.clipboard.writeText` 引用固化到模块
  闭包里的页面仍会走旧分支；通知 shim 报出的 `granted` 是伪造的授权状态，没有经过真实权限
  询问。远端页面结构或调用方式改变时需要同步 shim。
- 远端通知按 guest 转接：所有**打开着**的远端标签的 guest 都在运行，各自的通知队列按 1 s
  轮询取出并在应用文档重放，因此后台标签完成任务也会出现系统通知；关闭标签后它的通知引擎
  随 guest 一并卸载。
- 窗口标题接管依赖 desktop 外壳（Electron 主窗口）保持默认的 `page-title-updated` 行为：
  主窗口标题跟随主文档 `document.title`。若外壳改为自行管理窗口标题（例如 `preventDefault`），
  本插件便无法再影响窗口标题（标签页内行为不受影响）。远程标题**原样使用**，不截断、不拼接
  标签名；空/纯空白标题按本机标题处理。后台标签的标题更新只会被记录，等它再次激活才应用。
- 右键菜单按载体不同：`<webview>` 路径仍只处理 `mediaType === 'image'`（其他右键没有应用
  菜单）；native 路径额外提供文本/可编辑/终端原生菜单（见「native 视图的转接与输入路由」的
  矩阵），链接、空白区域与其他媒体类型不弹菜单。原生菜单项文案固定为中文，不跟随后壳的界面
  语言（主进程模块拿不到桌面的 locale 消息表）。
- native 路径的图片菜单仍是应用文档自绘菜单，打开期间会卸下被覆盖的视图（子视图在应用文档
  之上，否则菜单不可见也点不到），远端页面短暂不可见；关闭菜单重新挂载时走既有的延迟
  reveal，可能有短暂空帧。标签条菜单、`+` 面板与连接设置面板打开期间同理（视图被 suspend），
  面板背后显示的是图层的不透明占位底色，而不是被盖住的远端页面。
- 「复制图片」是 canvas 重编码得到的 PNG 位图：动图只取当前帧，EXIF/色彩配置等原始格式信息
  丢失（透明通道保留），超大图还受 Chromium 的 canvas 尺寸上限约束。
- 取图依赖 guest 页面的 image 元素：命中 `elementFromPoint` 或 `document.images` 的
  `src/currentSrc`；两者都失败时回退 `fetch(srcURL)`，跨源且无 CORS 的图片会落到
  「无法读取图片」。正常 harness 大图预览（blob:/同源）可用。

## 远程连接生命周期（tmux 长期存活）

一条连接的远端 dsh 放在名为 `dsh-gui` 的 tmux 会话中长期存活，**SSH 连接与 WSL 连接共用
同名会话、同一份日志与 token 文件**——两边绑定的都是回环地址，谁先启动的后端另一边都能直接
复用，因此不会互相重启。会话名、日志路径（`$HOME/.dsh-gui-remote.log`）与磁盘 token 文件
（`$HOME/.dsh-gui-remote.token`）都和 `plugins/remote/dsh-remote` 一致，多个外壳与同一台远端
主机（或同一个 WSL 发行版）可共享同一个后端。差异只在传输与承载层：本插件 SSH 经本机的原生
`ssh` 开隧道、WSL 经 `wsl.exe` 执行命令并由 WSL2 localhost 转发直连；desktop 壳用租约
`<webview>` 承载标签页，Tauri 壳经同一组路由与同一份配置建连、用子 webview 承载，所以切换
外壳可以继续同一个远端会话。`plugins/remote/dsh-remote` 收缩为本机后端与 Docker 连接，不再
自带 SSH 实现。

`up` 先对 `dsh-gui` 会话做一次幂等确保：会话 MISSING 或 STALE（面板已死）时新建会话并启动 dsh，
ALIVE 时直接复用、不重启。存活判定读远端磁盘 token 文件（token 采集自启动日志
`dsh web: ...?token=...`，以 `umask 077` 落盘）拼 `http://127.0.0.1:<localPort>/?token=<token>`
探活，303/2xx 即存活，无 token 的旧版后端按裸 URL 2xx 判定；未存活则清掉旧会话与旧 token，
连同旧日志一起清掉，在 tmux 里重启 dsh，重采集端口与 token、重开隧道、重探活。

任何「判定已死 → 重启」都先证明 SSH 传输可达（先跑到远端命令），断网或隧道断开不会误杀正在
运行的后端；失败路径只清理本次创建的隧道与本尝试新建的 tmux 会话，复用已有存活会话时失败不
清会话。进程就绪后按连接 id 选择本地隧道端口，经 `ssh -L` 转发，等隧道健康检查通过后
上报 `up`。

本地隧道端口由连接 id 推导：FNV-1a 32 位哈希落进 **41000–47000**（避开常见开发端口与
Windows 49152+ 临时段），从该端口起最多探测 8 个候选，被占用则向上顺延；8 个候选全被
占用才回退到系统临时端口，并在该标签连接日志里记一条 warn。稳定端口是 SSH 标签 origin
稳定的前提：页面 `localStorage` 按 origin 隔离，持久分区里的数据只有 origin 不变时才能
在重启后读到。每次分配都会写一行「本地隧道端口：<port>（由连接 id 推导）」，验收脚本
据此取证。

关闭标签（`down`）与退出应用（`dispose`）**只断开本地前端**：终止本机的隧道与 ssh 子进程、
把该连接移出活动表，**不发任何远端停止命令**。远端 dsh 与其承载的任务在 tmux 会话里继续
运行，下次打开同一连接直接复用；应用被强退或崩溃也不会留下孤儿进程，因此不存在也不会维护
`desktop-tabs-remote.json` 一类的进程记录。

**重启**（`POST .../restart`）与**关闭**（`POST .../shutdown`，仅 `ssh`/`wsl` 连接）是例外：
两者都先做 `down` 的本地清理，再对远端执行 `tmux kill-session -t dsh-gui` 杀掉共享会话里的
dsh 进程；重启随后走正常的 `up` 流程重新拉起并返回新的 URL，关闭不再拉起，成功后客户端移除
该标签。`remote` 标签没有远端 tmux 会话，重启由 supervisor 停止本机子后端后重新 spawn，
不提供关闭动作。重启不写配置，关闭只移除标签；两者都影响共享同一 `dsh-gui` 会话的其他标签/
外壳，那些页面需要再刷新或重启才能接上新进程（见「已知限制」）。

旧日志必须在建立新会话之前消失：pane 是交互式登录 shell，`~/.bashrc` 一类初始化完成前
`> $HOME/.dsh-gui-remote.log` 尚未执行，此时采集端口会读到上一轮残留的 `dsh web:` 行，把隧道
开到已关闭的端口。因此建会话的脚本先删日志与 token，pane 在重定向之前再删一次，新会话从
空日志开始输出；`kill` 本身只结束会话，失败清理留下的日志仍可用于排查。

远端启动因端口被占失败（`EADDRINUSE`）时，SSH 路径的错误文案会附带提示：默认启动命令会走
`--port 0`，或先结束远端旧实例；WSL 路径由端口扫描与失败分类处理（见下节）。

## WSL 远程连接

WSL 连接的**配置面板与启动流程与 SSH 相同**（同一套 `+` 面板、启动参数面板、连接日志与
占位页；`account` 走 `wsl.exe -u`），差异只在传输与端口：

- **传输**：每条命令是一次 `wsl.exe [-d <发行版>] [-u <账号>] -- bash -l -s` 调用，脚本经
  stdin 喂入（避免 Windows → WSL 的参数再解析），`WSL_UTF8=1` 让 wsl.exe 的提示为 UTF-8，
  旧版无视该变量时按 UTF-16LE 兜底解码。控制通道是**登录但非交互**的 bash：`-i` 会让交互式
  rc 把 OSC 3008 / 标题序列写进 stdout、把 prompt 写进 stderr，污染解析；后端本身仍在 tmux
  面板里用 `bash -l -i -c` 启动，nvm 之类的交互 rc 环境照旧生效（见「远端启动使用的 shell
  环境」）。
- **绑定与访问**：dsh 在 WSL 内绑 `127.0.0.1`（与 SSH 相同；`dsh web` 明确拒绝 `--host
  0.0.0.0`），**不开任何隧道**，Windows 侧经 WSL2 的 localhost 转发访问
  `http://127.0.0.1:<端口>/`；健康检查探活失败时若 WSL 内该端口仍在监听，错误文案会指出
  `localhostForwarding`（`.wslconfig`）可能需要开启或 `wsl --shutdown` 后重试。
- **端口从默认 3080 起、占用则向上递增**：候选端口必须**同时**在 WSL 内（`ss -ltn`，缺失时
  `netstat -ltn`）与 Windows 本机 `127.0.0.1`（试绑）空闲，最多扫描 20 个；WSL 内两种工具都
  没有时按空闲处理并记一条提示，由启动结果兜底。SSH 连接仍沿用 `port: 0` 让远端自选端口，
  不受影响。
- **区分「端口被占用」与「harness 本身启动失败」**：选中端口启动后若 pane 立刻退出/会话消失，
  按日志尾部是否出现 `EADDRINUSE` / `address already in use` 分类——是则换下一个端口重试
  （最多 10 次），否则立即报「WSL 内 dsh 启动失败（**不是端口占用**）」并回显 WSL 内日志尾部；
  tmux 缺失、工作目录不可进入、会话消失各有专门文案。启动命令里**写死了 `--port`** 时递增不会
  改变实际绑定端口：扫描从该端口起，若它被占用则在启动前直接失败并给出「去掉 `--port` 或先
  结束占用进程」的可操作提示。
- **共享会话**：WSL 用同一个 `dsh-gui` tmux 会话与 `$HOME/.dsh-gui-remote.{log,token}`；ALIVE
  时直接复用（先探活，不健康才重启）。关闭标签 / 退出应用只结束本地 `wsl.exe` 与隧道，
  **不发任何 WSL 内停止命令**，后端继续在 tmux 里运行、下次复用。
- **账号**：`account` 传给 `wsl.exe -u`；留空用发行版默认用户。注意 tmux 会话按用户隔离，
  同一发行版的不同账号各有自己的 `dsh-gui` 后端与端口。
- **前提**：Windows 已安装 WSL2 与目标发行版，发行版内有 `node`/`npm`（dsh 的运行前提）与
  `tmux`（复用会话的前提），并且 WSL2 的 localhost 转发可用（默认开启）。
- **日志**：WSL 内 `$HOME/.dsh-gui-remote.log`（与 SSH 共享），失败时错误文案回显其尾部；
  token 以 `umask 077` 落在 `$HOME/.dsh-gui-remote.token`，连接日志与 `/connections` 响应中
  一律显示为 `token=***`。

WSL 主机列表来自 `wsl.exe -l -v`（`{ name, state?, version?, default? }`）；没有 WSL 的机器
上该组为空，不影响 SSH 主机列表与已保存连接（两个列表各自独立失败）。

## 远程主机标签（ds-harness-remote）

`+` 面板新增第四组「远程主机」，把 [`ds-harness-remote`](https://github.com/liguobao/ds-harness-remote)
的主机与工作区打开为**独立 tab**：每个已保存的 `remote` 连接各起一个本地
`dsh web` 子后端，子后端的 gateway 在页面加载前整体切到目标主机/工作区，tab 的
`<webview>` 只加载子后端的回环 URL。`ds-harness-remote` 本体、P2P 协议与远端主机
都不改动。

- **为什么不是纯前端**：ds-harness-remote 的远程目标是**每个本地 dsh 进程一份**的
  `gatewaySwitch` 单例；官方所有浏览器 tab 共享同一个 `browserPeer`，gateway 调用
  没有 tab 标识。要在同一界面里同时看多个主机，必须每个 tab 有自己的后端进程。
- **子后端**：`<DSH_HOME>/gui/remote-tabs/<safe connection id>/home/` 是独立
  `DSH_HOME`；`profiles/remote-tab/` 是生成的子 profile：`node_modules` 复用父
  profile，`dsh.profile.bundles` 与父 `cordis.patch.yml` **原样复制**（没有白名单/
  排除清单），provider 只追加自己的 bundle/patch。子进程通过生成的 ESM loader 把
  `@deepseek-ai/*` 先解析到**宿主 runtime**、再 fallback 到父 profile，使核心包与
  宿主共享实例，profile-only 插件包也能加载；app-boot 仍会跳过 `link:` 类 bundle
  （更新、桌面壳、opencode/mcp 等），这是运行时行为而不是插件自身的清单。
- **身份**：provider（当前为 ds-harness-remote）负责把每个已保存连接 mint 成一个
  **owned client 设备**：由本机已授权的 Remote Host 通过服务器 `register-owned-role`
  自动注册（host → client 允许；client → client 会 409），不需要交互登录，也不会与
  父端客户端互相 `CONNECTION_REPLACED`。关闭 tab 只停进程、保留身份；删除连接才
  revoke 并删除 child home。没有 provider 时 remote-tab 功能报不可用，SSH/WSL 不受影响。
- **启动**：service 层从宿主解析 parent profile（`argv[3]`、`DSH_PROFILE_DIR`、
  `$DSH_HOME/profiles/<DSH_PROFILE|web>`），子运行时优先选**真实 dsh 运行时**：
  `DSH_REMOTE_TAB_RUNTIME` → `<runtimeRoot>/.harness` → 源码构建 → 父 runtimeDir（真实
  目录）→ 父 runtimeDir（asar 兜底）。子 Node 优先真实 Node：`DSH_REMOTE_TAB_NODE` →
  非 Electron 的 `npm_node_execpath` → PATH 上的 `node` → 运行时自带 Node → Electron
  兜底（asar + Electron 组合会直接给出可操作错误，不再让 loader 挂住）。子 CLI 与
  loader anchor 用选中的 runtime；子 home 生成 `remote-tab-loader.mjs`；spawn 参数为
  `[--expose-internals?] --experimental-loader <loader> <cli> --profile remote-tab
  --host 127.0.0.1 --port 0 --no-open`，环境擦掉父端 `DSH_PROFILE*`/session 键并注入
  独立 `DSH_HOME` 与 provider 的目标变量。
- **端口**：子后端用 `--port 0`，由系统分配随机回环端口，同一标签每次启动的 origin
  都会变。页面 `localStorage` 不依赖 origin 固定：视图层用 `guest-storage.ts` 做
  快照/恢复，按 scheme + hostname 匹配（本地端口变化仍恢复），刷新/重启前冲存，重启
  后把 guest 缺失的键写回。cookie、IndexedDB 与 HTTP 缓存仍随 guest 的进程内分区消失，
  跨重启不保留；要保住这三类数据需要上游把分区改成 `persist:`（不在本插件可控范围）。
  详见「远程标签的客户端存储（localStorage）」。
- **就绪**：stdout 同时出现 `dsh web: http://127.0.0.1:<port>/?token=…` 与
  `[remote-tab-boot] ready <deviceId> <workspacePath>` 才算成功（90 s 超时）；日志
  token 一律脱敏。bootstrap 在子进程里调用
  `dshRemoteClient.openRemoteWorkspace(deviceId, path)`，失败时子进程保留日志、父端
  tab 显示错误，菜单里的「刷新 / 重启」可重试。

**前提**：desktop 应用（Electron）或任何能提供 provider 的 dsh 宿主；ds-harness-remote
已登录并启用「允许控制本机」（host 授权用于 mint client 设备）；`dsh-remote-tab-boot`
已安装在当前 profile（`node plugins/remote-tab-boot/install.mjs` 或
`npm run build:desktop -- --plugins-only`，安装前退出桌面应用）。子进程需要一个真实的
dsh 运行时（默认 `<runtimeRoot>/.harness` 或源码构建）和一个真实 Node；只有 asar 运行时
+ Electron 时无法可靠加载 loader，会给出明确错误，可用 `DSH_REMOTE_TAB_RUNTIME` /
`DSH_REMOTE_TAB_NODE` 指定。安装/重启后生效。

**配置**：`<DSH_HOME>/gui/desktop-tabs.json` 的连接条目：

```json
{
  "id": "remote-<hash>",
  "title": "Desktop-ZgblKylin · /srv/app",
  "type": "remote",
  "remote": {
    "targetDeviceId": "…",
    "targetName": "Desktop-ZgblKylin",
    "workspacePath": "/srv/app",
    "backend": "harness"
  }
}
```

URL/token 只在运行时内存里，不落盘。

**路由**（除现有 `/desktop-tabs/api/*` 外）：

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/desktop-tabs/api/remote-hosts` | ds-harness-remote 的在线主机列表 |
| GET | `/desktop-tabs/api/remote-workspaces?targetDeviceId=<id>` | 该主机的 harness 工作区；父端处于 remote 模式时拒绝 |
| POST | `/desktop-tabs/api/connections/<id>/forget` | 停子后端 + revoke 子设备 + 删 child home（删除连接用） |

**集成限制**：

- 仅桌面应用（Electron）有标签条；Tauri 壳不渲染远程主机组。
- v1 只支持 `harness` 工作区；Codex/Cursor/ACP 目录在 host 路由被过滤。
- 父端 `ds-harness-remote` 处于 remote 模式时不做工作区实时发现（同身份第二次
  control 连接会顶掉现有连接）；已保存连接仍可直接打开。
- 一个已保存连接一个子进程；同一主机不同工作区请保存多条连接（各自独立 client
  设备）。子后端有自己的本地 settings（父 `cordis.patch.yml` 与 provider 声明的
  homeFiles 在首次生成时复制）；远端设置仍由远端提供。
- 子页面是 guest webview，没有 desktop 壳的 preload；依赖 `window.dshDesktop` 的
  客户端插件（例如 better-sidebar 的 desktop preset）可能只渲染 Web fallback。
- app-boot 在子 profile 中会跳过一些 `link:` bundle（更新、desktop-tabs、dsh-remote、
  opencode/mcp 等）；这是 app-boot 的解析行为，不是插件的 bundle 清单。
- 子后端成本：每个打开的 tab 一个 Node 进程；关闭 tab 才释放。设备会出现在账号
  设备列表，删除连接时回收；远端 Host 的 trusted-peers 上限 256，避免无限创建连接。
- 当前 provider 是 ds-harness-remote 0.6.3；通用 core 不直接依赖它，provider 缺失时
  远程标签功能报不可用，SSH/WSL 与其余界面不受影响。provider 依赖 ds-harness-remote
  的公开/非 `#private` 运行时字段（`dshRemoteClient.server`、`.identities`、
  `dshRemote.serverApi`）、CLI 输出与 profile 配置语义；升级该包或 dsh 运行时后需要回归。

## 远端启动使用的 shell 环境

远端启动命令在 `dsh-gui` tmux 面板里经 `bash -l -i -c`（登录 + 交互）执行，与
`plugins/remote/dsh-remote` 的 tmux 启动同款，不是 `ssh <host> <command>` 的默认非登录
非交互 shell。原因是远端常把 Node/npm 装在 nvm 之类的版本管理器下，而它们的 PATH 只由
交互式 `~/.bashrc` 注入；被守卫的 rc（`case $- in *i*) ;; *) return;; esac`）在非交互
shell 里直接返回，于是启动会退回系统 Node。系统 Node 过旧时这种失败是**静默**的：dsh CLI
入口写作 `if (import.meta.main) await runCli()`，Node 20 上 `import.meta.main` 为
`undefined`，进程不打印任何内容并以 0 退出，表现为「远端进程已启动」但永远等不到启动 URL。

面板输出重定向到 `$HOME/.dsh-gui-remote.log`；日志首行回显本次启动实际使用的 Node 版本
（`node -v`），用来直接确认用的是哪套运行时。重定向前先删除旧日志，切断了登录 rc 初始化
窗口内读到上一轮启动地址的路径。

## 构建与安装

```powershell
npm run build                             # 装进 <runtime-root>/.dsh/profiles/web（Tauri 壳使用）
npm run build:desktop -- --plugins-only   # 装进 <runtime-root>/.dsh/profiles/desktop（desktop 壳使用）
```

两个 profile 都安装本插件（`install.mjs` 不再按 profile 短路）：`web` profile 里只有 host 半
生效，`desktop` profile 里 browser 半额外挂载标签条。Tauri 壳构建时还会把
`src/client/ui/connection-list.js` 与 `src/client/ui/connection-settings.js` 原样复制到
`src-tauri/ui/`（生成物，`.gitignore` 排除），让该壳的 SSH 页复用同一份控件。

包内直接构建：`pnpm install && pnpm run build`（产出 `lib/index.js` 与 `lib/client.js`）。

行为测试直接以 Node 运行 `tests/` 下的脚本（`pnpm run test` 依次执行）：`remote.test.mjs`
（host 半的会话脚本、重启与关闭顺序及路由、本地隧道端口的推导/顺延/回退）、`wsl.test.mjs`（WSL 传输层：输出解码、发行版列表解析、端口探测
脚本、启动失败分类、错误码诊断、脚本通道清洗）、`panel.spec.ts`（双壳共用控件：`+` 面板三组、
连接方式前缀、WSL 主机行、搜索筛选与折叠、行内编辑/删除、配置面板账号字段与 draft、预设与
确认取消、失败文案在面板内可见、两面板的可见性回调只报一次开/关）、`tab-menu.spec.ts`（标签操作菜单：四项与图标、禁用项、选中/关闭、
定位夹取、键盘导航与 Esc 焦点归还）、`view-retention.spec.ts`（切换保留、刷新卸载、租约与轮询
释放、窗口标题跟随活跃标签与恢复）、`window-title.spec.ts`（窗口标题状态机：采样、接管期间
写回、远程切换不重采样、恢复与 dispose）、`clipboard-relay.spec.ts`、`notify-relay.spec.ts`
与 `image-menu.spec.ts`（远端图片右键菜单：取图脚本、菜单定位与关闭、复制、失败文案、视图层
`context-menu` 接线）、`native-view.spec.ts`（native 视图层：通知与图片菜单中继、浮层门的
引用计数与切换标签、`suspend`/`resume` 状态标记与 dispose 清理）、`guest-storage.spec.ts`
（远端标签 localStorage 快照：只写回缺失键、
保存与恢复往返、256 KiB 上限与诊断、sessionStorage 标记阻止二次重载、端口变化仍恢复、
跨 host 不迁移、周期保存与单飞写入、拆除前冲存的成功/失败/超时、按标签删除）、
`remote-tab-supervisor.spec.ts`（远程标签子进程生命周期：就绪握手、超时、异常退出、
token 脱敏与 `warn` 状态日志）。
