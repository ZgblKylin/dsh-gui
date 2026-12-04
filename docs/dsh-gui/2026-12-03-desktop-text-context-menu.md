# desktop 远端会话的文本与编辑右键菜单

## 缺陷现象

通过 desktop 的 remote 标签经 SSH 连到远端会话后，sidebar 终端里选中文本再右键没有菜单；同一终端在本机会话里右键会得到编辑菜单，其中的「复制」复制终端选区。

## 机制

`deepseek-harness/apps/desktop/src/main.ts` 的 `webContents.on('context-menu', …)` 只挂在主窗口上：`isEditable` 时给出撤销/重做/剪切/复制/粘贴/全选，存在选区文本时给出「复制」。xterm 在右键时把隐藏的输入 `textarea` 移到光标下并 `select()` 终端选区，主窗口因此满足 `isEditable`，本地终端得到编辑菜单。

远端标签的页面跑在租约 `<webview>` guest 里，Electron 不为 guest 提供默认右键菜单，主进程也没有给 guest 装 `context-menu` 处理器。应用文档的渲染进程能收到 guest 的 `context-menu` 事件，`plugins/desktop-tabs` 的视图层按事件参数分流：`mediaType === 'image'` 交给图片菜单，其余交给文本/编辑菜单。

## 实现

- **通用弹层**：`src/client/popup-menu.ts` 承载条目/分隔符渲染、键盘导航、锚点或视口坐标定位与夹取，以及 Esc、菜单外 `pointerdown`、窗口 `blur`/`resize`/`scroll`、选择和 dispose 的关闭路径。标签操作菜单是它的适配器，保留原有 `aria-expanded` 与焦点行为。
- **文本菜单**：`src/client/text-menu.ts` 按 `params.isEditable`、`params.selectionText`、`params.editFlags` 生成菜单。可编辑目标给出撤销/重做/剪切/复制/粘贴/全选，禁用状态取自 `editFlags`；非编辑目标的选区非空时只给出「复制」；两者都不满足时不打开菜单，与主窗口一致。
- **命令执行**：`src/client/view.ts` 保存打开菜单的 guest，条目激活后调用该 `<webview>` 的 `undo`/`redo`/`cut`/`copy`/`paste`/`selectAll` 编辑命令。xterm 的 `copy` 事件处理器把终端选区写入剪贴板，因此终端复制与本地一致；粘贴由 xterm 的 paste 处理器送入 PTY。
- **焦点与生命周期**：菜单打开时聚焦首个可用条目；关闭时把焦点交还当前活跃 guest，切换/隐藏/刷新/关闭标签和 dispose 都会关闭菜单。被替换的 guest（generation 失效）不再打开菜单。

## 验证

包内测试用 Node 直跑的 fake DOM 覆盖：条目与分隔符、「全选/复制/粘贴」等禁用态、纯选区只有复制、空选区不打开、坐标夹取、点击/键盘/Esc/菜单外关闭、焦点归还与 dispose 后不再创建 DOM。视图层测试通过 fake `<webview>` 派发 `context-menu`，断言文本与编辑两类参数分别打开菜单、点击后执行对应 guest 命令、隐藏图层关闭菜单、被替换 guest 不再打开菜单。

实机验证：连上远端标签后，在会话文本或 sidebar 终端选中文本右键应出现「复制」，点击后粘贴得到所选文本；在输入框右键应出现编辑菜单，禁用状态与 `editFlags` 一致，粘贴可用；图片右键仍只出现「复制图片」。

## 文件

- `plugins/desktop-tabs/dsh-desktop-tabs/src/client/popup-menu.ts`：通用弹层与关闭生命周期。
- `plugins/desktop-tabs/dsh-desktop-tabs/src/client/text-menu.ts`：文本/编辑菜单条目与命令回调。
- `plugins/desktop-tabs/dsh-desktop-tabs/src/client/tab-menu.ts`：标签菜单适配器。
- `plugins/desktop-tabs/dsh-desktop-tabs/src/client/view.ts`：guest `context-menu` 分流、菜单 guest 与编辑命令。
- `plugins/desktop-tabs/dsh-desktop-tabs/src/client/styles.ts`：文本菜单样式。
- `plugins/desktop-tabs/dsh-desktop-tabs/tests/text-menu.spec.ts`：文本菜单测试。
- `plugins/desktop-tabs/dsh-desktop-tabs/tests/image-menu.spec.ts`：视图层对两类菜单的接线测试。
