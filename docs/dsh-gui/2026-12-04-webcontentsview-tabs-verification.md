# 自建 WebContentsView 标签层验证报告

本报告记录在验证 worktree `.staging/dsh-gui`（分支 `staging/verify`）中实现并验证「主进程自建 WebContentsView 标签层」方案的结果。方案背景与设计取舍见 `2026-12-04-self-hosted-webcontentsview-tabs.md`。

## 结论

核心机制已跑通并在真实 SSH-WSL 远端连接上验收：主进程创建的标签视图使用 `persist:dsh-tabs-<sha256(tabId)>` 持久分区，远端 UI 正常上屏，重启后远端页面的 `localStorage` 可读回。通知、剪贴板、代码框复制、图片右键菜单四类中继在 native 路径上工作正常；侧栏终端右键菜单在两条路径上都没有菜单，无需适配。

未决项与应用级快捷键有关：主进程能匹配组合键并把事件送达渲染页，但渲染页的应用级命令执行未能确认，详见「已知限制」。

## 机制现状

主进程模块 `desktop/tabs-view/main.mjs` 由构建期补丁从 `apps/desktop/src/main.ts` 动态导入，注册 `dsh-tabs:create/setBounds/show/hide/destroy/focus/execute` 通道与 `dsh-tabs:title/notify/context-menu` 事件。预加载补丁把同一套 API 暴露为 `window.dshDesktop.tabViews`，仅主框架可见。

客户端 `plugins/desktop-tabs/dsh-desktop-tabs/src/client/native-view.ts` 实现与 `<webview>` 路径相同的 `RemoteView` 接口，`view.ts` 在 `dshDesktop.tabViews` 存在时选择 native 实现，否则保持 `<webview>` 实现。`dsh web` 页面不存在 `window.dshDesktop`，完全惰性。

视图分区的键是标签 id 的 sha256，同一标签在重启后命中同一分区；SSH 标签的本地隧道端口由连接 id 确定性地推导（`src/remote/port.ts`），因此 origin 跨重启稳定。上屏需要一次可见性跳变：挂载后约 50 ms 对视图 `webContents` 执行 `setBackgroundThrottling(true→false)`，原因是 Electron 44.11.5 的 `WebContentsView` 可见性传播缺陷。

## 验收证据

SSH-WSL 标签连接远端后端后，native 视图加载 `http://127.0.0.1:46284/` 并在屏幕上渲染远端 UI；两轮重启的 origin 与分区一致，第二轮读到第一轮写入的 `dsh.skin-manager.preferences.v2`。

通知：视图内 `new Notification()` 经 shim 与 `console-message` 转成 `dsh-tabs:notify`，应用文档构造系统通知，桌面截图可见。

剪贴板与代码框复制：视图内写入后主进程 `clipboard.readText()` 相同；主进程写入后视图可读回；`document.execCommand('copy')` 路径生效。

图片右键菜单：视图 `context-menu` 事件带窗口内容坐标送达渲染页，菜单在应用文档绘制并完成复制；由于原生视图合成在页面之上，菜单打开期间先卸下视图，关闭后重新挂载。

输入：Ctrl+F 等组合键到达视图页面；主进程命中组合键并发出 `dsh-desktop:shortcuts-input`。

完整证据与驱动脚本位于 `.work/tabsview-bridge/`、`.work/tabsview-accept/`、`.work/tabsview-onscreen/`、`.work/tabsview-origin/`、`.work/tabsview-relays/` 的 `report.md` 与 `evidence/` 目录。

## 已知限制与风险

应用级快捷键：主进程匹配与 IPC 送达已确认，渲染页是否执行未确认；该路径在未改动的本机页上同样存在，需真实键盘复测。

端口漂移：候选隧道端口被占用时顺延，origin 随之变化，该标签旧的 `localStorage` 不可见；8 个候选全被占用时回退随机端口。

WSL 标签未验证：WSL 链路不经过本地隧道端口，origin 取自 WSL 内端口扫描。

原生视图遮挡页面弹层：`WebContentsView` 永远位于应用文档之上，插件自己的面板与设置弹层会被遮住。图片菜单用卸下视图规避，其他弹层尚未处理。

分区清理：删除标签不删除 `<userData>/Partitions/dsh-tabs-<hash>`，分区内的远端数据长期保留。

打包与升级：Windows 重打 asar 不影响签名对象；macOS 会破坏 bundle 签名，需要重新签名与公证。入口由本仓库接管后，上游对入口、窗口创建时序或预加载协议的改动都需要同步。

## 改动清单

验证分支包含六个提交，从 PoC 到中继适配逐层推进：

- `7f7db3e` 引入 tab view PoC 与构建期补丁机制；
- `1f47859` 增加 PoC 的窗口显示开关；
- `47ceb70` 实现主进程桥、预加载暴露与客户端 native `RemoteView`；
- `56880c9` 用可见性跳变修复上屏；
- `80a0f9e` 为 SSH 标签固定本地隧道端口；
- `31be16b` 补齐通知、剪贴板、图片菜单与输入路由。

涉及文件：`desktop/tabs-view/main.mjs`、`scripts/desktop.mjs`、`plugins/desktop-tabs/dsh-desktop-tabs/src/client/{bridge,native-view,view,view-contract,notify-relay}.ts`、`src/remote/{port,session,index}.ts` 与对应测试、README。

## 下一步

合并回主分支需要主人审批；合并后由主人重新构建。中继的后续改进包括视图内自绘菜单或主进程原生菜单以替代卸下视图、删除标签时清理分区、以及应用级快捷键执行路径的复测。
