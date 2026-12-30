# plugins/harness

dsh 工程官方插件组：把 `@deepseek-ai/dsh-*` 官方实验插件统一在一个 wrapper 里管理。installer 平铺，`skills/` 是唯一子目录。`install.mjs` 是流水线入口，按顺序加载目录里的各插件 installer，`skills/` 存放 WSL 专用 skill 模板、由 `wsl-workarounds.mjs` 安装。本 wrapper 安装 Browser Use（Playwright MCP）与侧栏对话（`/side`，官方实验插件）两组插件，并在安装/构建时用 `cua-legacy.mjs` 清理 rc.2 之前旧 Computer Use wrapper 留在 profile 里的两个旧 npm 依赖与两段手工 insert（所有平台），用 `auto-review-legacy.mjs` 清理旧版自研 `dsh-auto-review-model` 模型覆盖插件留下的依赖、bundle 选择与 profile patch 覆盖（`dsh-v0.4.0-alpha.1` 起官方 Auto review 自带审查模型选择），用 `cua-windows.mjs` 在 Windows 上迁移已退役的旧 Computer Use bundle 选择并清理旧的 helperPath 覆盖；Computer Use 自 `dsh-v0.4.1-alpha.1` 起默认开启，本体与它的原生 helper 都不由本仓库安装（见下文「Computer Use」）。Agent Teams 已内置在 web-app 组合中，旧的可选 bundle 已退役；Auto review 本体仍是随 dsh 安装提供的官方可选 bundle，由插件页开关直接管理，本 wrapper 不安装它。本 wrapper 不派生任何 preset。

| 文件 | 插件 | 说明 |
| --- | --- | --- |
| `install.mjs` | — | 流水线入口，依次加载所有平铺 installer |
| `cua-legacy.mjs` | Computer Use 旧安装迁移 | 从 rc.2 之前的 profile 自动清除旧 wrapper 的两段手工 insert 与两个直接依赖（`@deepseek-ai/dsh-computer-use` / `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native`），通过 `dsh plugin remove` 让 pnpm 一并清掉被提升的旧包与 lockfile；所有平台执行、幂等 |
| `auto-review-legacy.mjs` | Auto review 模型覆盖旧安装迁移 | 从旧 profile 自动清除已退役 `dsh-auto-review-model` 的依赖、`dsh.profile.bundles` 选择、旧手工 insert 与 `- id: auto-review-model` 覆盖块，通过 `dsh plugin remove` 让 pnpm 一并清掉链接与 lockfile 条目；所有平台执行、幂等 |
| `browser-use.mjs` | Browser Use (Playwright MCP) | 独占浏览器提供方注册服务 + Playwright MCP 提供方 |
| `sidechat.mjs` | Side conversations（侧栏对话） | 官方实验插件：`/side` 从当前对话最后一个已完成回合分支出侧栏对话 |
| `cua-windows.mjs` | Computer Use（Windows） | 迁移已退役的 `@deepseek-ai/dsh-cua-bundle` 选择，并移除本仓库早先写入的 `cua-windows` 行 `helperPath` 覆盖（官方 npm 包自 `0.2.3-alpha.4` 起自带 helper）；不再写 `ui-cua.enabled`（上游默认已为 true），保留已有 `ui-cua` profile 配置；非 Windows 平台跳过 |
| `wsl-workarounds.mjs` | — | WSL 专用 skill 与 AGENTS.md 小节的安装逻辑，由 `scripts/dsh-gui.mjs` 在全局模板安装后调用 |
| `skills/` | — | WSL skill 模板：`wsl-edge-browser-use`、`wsl-computer-use`，以及一次性安装 skill `wsl-xvfb-service` |

## WSL workaround

WSL 下 browser-use 与 computer-use 各有一处环境限制：browser-use 无法连接 Windows 端 Edge 监听的 loopback 调试端口；computer-use 无法使用 WSLg 的 X 显示（Weston 占用窗口管理器，Xwayland 的 root window 不可截图）。`wsl-workarounds.mjs` 在 `scripts/dsh-gui.mjs` 的 `setup` / `build` 流程中、全局 agent 模板安装之后执行，仅在检测到 WSL 时安装以下内容：

- 把 `skills/wsl-edge-browser-use/SKILL.md` 与 `skills/wsl-computer-use/SKILL.md` 复制到 `<DSH_HOME>/skills/`，目标文件已存在时不覆盖；
- 在 `<DSH_HOME>/AGENTS.md` 末尾追加两个独立小节（`## WSL workaround：Edge browser-use 端口转发` 与 `## WSL workaround：computer-use 虚拟桌面`），以标题行作为幂等键，已存在时不再写入；
- 检测 `~/.config/systemd/user/xvfb.service` 与 `openbox.service`，缺失时在终端以强调字体提示用户后续通过 dsh 会话按一次性 skill `wsl-xvfb-service` 安装虚拟桌面。

一次性安装 skill `wsl-xvfb-service` 不复制到 `<DSH_HOME>/skills/`：它检测真实环境（二进制路径、可用显示编号、分辨率、已有 service）后生成 Xvfb 与 openbox 的 systemd user service，只需执行一次。虚拟桌面装好之后，computer-use 的日常说明由 `wsl-computer-use` 提供。

Auto review 是随 dsh 安装提供的官方可选 bundle（`@deepseek-ai/dsh-experimental-auto-review`，见 `deepseek-harness/packages/util/official-bundles/src/bundles.ts` 的 `OPTIONAL_BUNDLES`）：插件页（插件 → 自动权限模式）的开关把它写入 profile 的 `dsh.profile.bundles`，本 wrapper 不安装它，也不向 patch 层写入任何 preset 声明。Agent Teams 现在由 web-app 组合内置（见下一节）。**Browser Use 的两个包都不声明 `dsh.bundle.patch`**，是普通 npm 依赖，由 `browser-use.mjs` 通过共享流水线的显式 `mount` 选项写入两行 insert（服务行 + 提供方行，提供方行带 `config`）。Computer Use 是 `@deepseek-ai/dsh-web-app` bundle 的内置部分（`cua.patch.yml`），本 wrapper 不写它的 insert 行；`ui-cua.enabled` 自 `dsh-v0.4.1-alpha.1` 起默认 `true`，本 wrapper 不改写它。

## Agent Teams

Agent Teams 由 web-app 组合内置（自 `dsh-v0.2.2-rc.3` 起）：`deepseek-harness/packages/bundle/web-app/cordis.patch.yml` 的 `ui-agent-team` 行挂载 `@deepseek-ai/dsh-client-ui-agent-team`，不需要安装或开关。旧的 `@deepseek-ai/dsh-experimental-agent-team-profile` 已列入 harness 的 `RETIRED_BUNDLES`（`deepseek-harness/packages/util/official-bundles/src/bundles.ts`，`dsh-v0.2.2-rc.1` 时即如此），不在 `OPTIONAL_BUNDLES` 中；profile 的 `dsh.profile.bundles` 若仍保留该包名，启动时会被跳过并打印一条告警（`packages/boot/app-boot/src/profile.ts` 的 `reportSkippedBundles`），可以直接删除该条目。本仓库不安装它，也不派生 preset。

### 当前状态

该实验 bundle 已 retired、不再加载，此前记录的「实验 bundle 与官方 preset 的 delegation 工具错配」不再适用于当前组合；本仓库不向 preset 层写入任何声明，也不假设内置 Team 组合的具体工具面。

## Auto review

官方 `@deepseek-ai/dsh-experimental-auto-review` 是 LLM 授权审查层，随 dsh 安装提供，并列入 harness 的 `OPTIONAL_BUNDLES`。本仓库不安装它：插件页（插件 → 自动权限模式，英文 Auto permission mode）的开关把该 bundle 写进 profile 的 `dsh.profile.bundles`。

### 用途

Auto 模式由审查模型对同一次模型回复中的全部工具调用一起审查：一次回复中第一个
到达的调用为整条回复发起一个审查请求（默认跟随主模型，可在「插件 → 自动权限模式 →
设置」中选择其他模型或推理等级）。`run_code` 连同它的程序作为一个调用审查，程序
内部的 `tools.*` 调用由这次审查覆盖。审查通过后调用按 Full access 执行（复用未改变
的 `danger-full-access + never` 旋钮），拒绝则 body 绝不执行。默认 `auto-review` 行
的 `config.safeCalls` 为 `true`，只有全部调用都是安全调用的回复才跳过审查；设为
`false` 后，每次包含工具调用的回复都要审查。

审查按每个调用的风险（`low` / `medium` / `high`）与用户授权的关系（`direct` /
`indirect` / `forbidden`）判断，记录随 Session 保存。任一调用被审查器拒绝，整条
回复的所有调用都不执行：被拒调用返回 `AUTO_REVIEW_DENIED`，同批被放行的兄弟调用
返回 `AUTO_REVIEW_STOPPED`。审查失败时，有人值守的会话会就整次回复向用户询问一次，
用户拒绝时为 `AUTO_REVIEW_USER_REJECTED`；委派子 Agent 与 `--approval-policy never`
的 headless 运行无人可问，返回 `AUTO_REVIEW_FAILED`。插件未加载时，选择 Auto 的
会话所发调用由权限归属方的 guard 以 `AUTO_PRESET_UNAVAILABLE` 拒绝。

加载要求 profile 的 `permission` 行同时配置 `workspace-write` 与
`danger-full-access` 预设，否则加载失败。运行中移除插件会把存活的 Auto 会话通过
现有预设写入器迁移到 Workspace write（同时设置 `ask` 审批策略），有常驻终端等无法
收窄沙箱的会话改为迁移到 Full access；应用关闭时保留所选预设。

含 `deepseek` 的审查模型 id（不区分大小写，无论由哪个提供商提供）使用更严格的
规则，其余模型使用标准规则。

详细机制见官方包源码
`deepseek-harness/packages/experimental/auto-review/README.zh.md`；设计依据见归档的决策记录
`deepseek-harness/.agents/notes/archived/feature/2026-08-28-auto-review.zh.md`（仅历史参考）与现行记录
`deepseek-harness/.agents/notes/implemented/feature/2026-11-10-auto-review-response-review.zh.md`。

### 审查模型选择

自 `dsh-v0.4.0-alpha.1` 起，Auto review 通过官方 `auxiliary-model` 的 `auto-review` 槽位解析审查模型：默认跟随主模型，也可在「插件 → 自动权限模式 → 设置」中指定提供方、模型与推理等级（偏好行为 `auxiliary-model-auto-review`：`auxiliary-model-auto-review` 行的 `config.model` 默认 `primary`，可设 `auxiliary` 或 `{ provider, model }`，`config.reasoningEffort` 覆盖推理等级；见 `deepseek-harness/packages/llm/auxiliary-model/README.zh.md`）。本仓库原先自研的 `dsh-auto-review-model` 改派插件因此退役并删除。旧 profile 中残留的依赖、bundle 选择与 `cordis.patch.yml` 里的 `- id: auto-review-model` 覆盖由 `auto-review-legacy.mjs` 在下次安装/构建时自动清理，无需手工操作。

## Browser Use (Playwright MCP)

> **当前状态：正常安装。** 本 wrapper 曾在 0.1.6-alpha.2 上屏蔽安装，因为提供方把
> MCP 工具注册进共享/全局层，同一 host 只有第一个存活 Session 能用，之后每个
> Session 都建立失败。根因是 profile 里多出一份 `@deepseek-ai/dsh-scope` 模块实例
> （上游 issue #4573），其按模块实例生成的 scope 标签宿主注册表不认。
> `dsh-scope` 在 0.1.7-alpha.1 前后改为 peer 声明，提供方也改为每个存活 Agent 持有
> 一份 `SessionResources` 并把 MCP 客户端挂进该 Agent 的 scope，因此每个 Session
> 各自拿到浏览器客户端。副本实测见
> [`docs/dsh-gui/2026-09-26-browser-use-unmask.md`](../../docs/dsh-gui/2026-09-26-browser-use-unmask.md)。

### 安装内容

| 项 | 位置 | 说明 |
| --- | --- | --- |
| `@deepseek-ai/dsh-browser-use@0.4.1-alpha.1` | web profile | 独占具名浏览器提供方注册服务（`ctx.browserUse`），一次只允许激活一个提供方 |
| `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp@0.4.1-alpha.1` | web profile | 通过 `@playwright/mcp` 的逐 Session Chromium 浏览器工具（工具名 `mcp__playwright-mcp__<tool>`） |

两个包都精确 pin `0.4.1-alpha.1`，与本仓库 pinned 的 `dsh-v0.4.1-alpha.1` 运行时
配套（Playwright MCP 提供方的 `@deepseek-ai/dsh*` peer 全部指向 `0.4.1-alpha.1`）。
**这个 pin 必须随 harness 同批移动**：准入闸门拿运行中的 dsh 版本逐条比对每个
`@deepseek-ai/dsh*` peer，peer 指向更早运行时的包会被 0.4.1-alpha.1 的准入闸门拒绝。
dsh 家族实验包的 npm `latest` dist-tag 落后于已发布的 prerelease，不能通过
`@latest` 或范围解析。均为 prerelease，进不了 Community Market。核心服务先装：
提供方 inject `browserUse`。

### 挂载与配置

两者都不声明 `dsh.bundle.patch`，属普通 npm 依赖，`browser-use.mjs` 走共享流水线
的显式 `mount` 选项写入两行 insert（生成的样式如下）：

```yaml
- insert:
    - id: browser-use
      name: '@deepseek-ai/dsh-browser-use'
- insert:
    - id: browser-use-playwright-mcp
      name: '@deepseek-ai/dsh-experimental-browser-use-playwright-mcp'
      config:
        mode: launch
        headless: true
```

配置字段：`mode`（必填，`launch` / `attach`，本次提供方激活期间固定）、`headless`
（默认 true）、`executablePath`（上游发现 / 本机 Chromium）、`endpoint`（attach 时
必填）、`toolCallTimeoutMs`。`mode: attach` 需要向已运行浏览器的调试端点（HTTP(S)
调试 URL 或 WS(S) 浏览器端点）提供 `endpoint`；新 Session 初始化时占用该连接，卸载
时才释放。默认 `mode: launch` + `headless: true`。

`browser-use.mjs` 在安装时从标准 Windows 位置解析一个 Chromium 可执行文件
（`DSH_BROWSER_EXECUTABLE` 可覆盖；缺省找 Google Chrome / Microsoft Edge 的
x64/x86 安装路径），找到就写进提供方行的 `config.executablePath`，找不到则省略该
字段、交由上游浏览器发现。想改用 `mode: attach` 或指向其它二进制，直接编辑
`.dsh/profiles/web/cordis.patch.yml` 里那两行的 `config` 即可。

### 使用时

```powershell
npm run install:plugins        # 或 npm run build
```

安装并重启后，在允许浏览器工具且支持图片输入的模型路由上（例如官方 DeepSeek 路由），
模型才会可见 `mcp__playwright-mcp__<tool>` 工具集与浏览器指导；`mode: launch` 下每个
存活 Session 各持一份自己启动的浏览器。浏览器模式由 profile 组合中的该 `config` 行
决定，不是会话级开关。把浏览器工具留在 `<unlisted-tools>`（`toolOrder`）中，避免无
浏览器连接的 Session 无法组装提示词。

### 已知限制

- **每个存活 Session 各持一份浏览器客户端**：提供方通过
  `SessionResources` 为每个存活 Agent 惰性获取一份 mcp-client，并把它挂进
  `createScope(ctx, agent)` 生成的 Agent 作用域，因此工具（`mcp__playwright-mcp__*`）、
  提示词段（`mcp:playwright-mcp`）与资源服务器（`playwright-mcp`）只对该 Agent 可见。
  副本实测：连开两个会话时后端下出现两个独立的 `@playwright/mcp/cli.js` 进程，两个
  会话都建立成功。此前 0.1.6-alpha.2 会因 profile 里多出一份 `@deepseek-ai/dsh-scope`
  而把注册写进全局层，第二个会话直接建立失败（上游 issue #4573；`dsh-scope` 改为
  peer 声明后消失）。
  `mode: attach` 是唯一跨会话争用的路径：第二个会话拿不到该连接时**不报错**，只是没有
  浏览器工具（工具被掩码、提示词段被摘除），可继续其它轮次。

- **启动失败仍会让该次会话创建失败**：提供方以 `failOnStartupError: true` 启动 MCP，
  而 `agent/created` 是 serial 事件、其监听器失败会 reject agent 创建。缺 Chromium、
  spawn 被拦或包损坏时该次会话建不起来；修好环境后新建会话即可。同族的
  Chrome DevTools MCP 与 Stagehand native 提供方本 wrapper 不安装。

- **每个部署一次只启用一个浏览器提供方**；`dsh-browser-use` 服务本身不持有浏览器
  状态，注册位由提供方独占（`ctx.browserUse.register`）。本 wrapper 只安装 Playwright
  MCP 提供方，同一族的 Chrome DevTools MCP 与 Stagehand 均未安装。
- **仅支持 Chromium**；不能切 Firefox / WebKit。启动失败或取消会拒绝 Session 创建或
  恢复并触发清理，断开的客户端不重试——修复原因后新建 Session（或卸载重装）。
- 连接独占仅限本提供方实例内；外部进程与浏览器用户仍可改动同一页面。
- 无系统 Chromium 且未装 Playwright 自带浏览器时，`mode: launch` 会失败：需安装
  Playwright 浏览器（如 `npx playwright install chromium`）或用
  `DSH_BROWSER_EXECUTABLE` / 编辑 `config` 指定 `executablePath`。
- 工具 schema 跟随固定的实验依赖版本，不承诺 DSH 稳定性；浏览器工具与截图会增加
  工具目录与提示词文本（幻像 KV Cache 前缀复用率可能变化）。

## Computer Use（内置插件）

自 `dsh-v0.3.0-rc.2` 起，Computer Use 是内置插件：相关的装载行随 `@deepseek-ai/dsh-web-app` bundle 的 `cua.patch.yml` 提供，不再有可选的 `@deepseek-ai/dsh-cua-bundle` 包（已退役，旧的 profile 选择由运行时迁移或本仓库的 `cua-windows.mjs` 清掉）。本 wrapper 不安装 Computer Use 的任何 npm 包，也不写它的 insert 行；`ui-cua.enabled` 自 `dsh-v0.4.1-alpha.1` 起默认 `true`，本 wrapper 不写入或改写这个开关，已有 profile 配置原样保留。

### 组合

`@deepseek-ai/dsh-web-app` 的 `cua.patch.yml` 插入以下行，全部经 `cuaEnabled` 能力门控：

| id | 包 | 说明 |
| --- | --- | --- |
| `ui-cua` | `@deepseek-ai/dsh-cua` | 工具面与 `cuaAccess` 服务（总开关 `ui-cua.enabled`、权限与应用授权、PTC 配置）；非 macOS / Windows 平台整行禁用 |
| `cua-runtime`（`group: true`） | `@deepseek-ai/dsh-cua/runtime-group` | 运行时的分组容器，包含下列六行 |
| `cua-provider-registry` | `@deepseek-ai/dsh-computer-use` | 独占具名桌面提供方注册服务（`ctx.computerUse`），一次只允许激活一个提供方 |
| `cua-windows` | `@deepseek-ai/dsh-cua-windows` | Windows 提供方：按 AUMID 发现应用、观察并操作明确选择的窗口（仅 win32） |
| `cua-macos` | `@deepseek-ai/dsh-cua-macos` | macOS 提供方（仅 darwin） |
| `frame-forwarding` | `@deepseek-ai/dsh-frame-forwarding` | 帧转发 |
| `app-cast` | `@deepseek-ai/dsh-app-cast` | 应用投屏 |
| `cua-animations` | `@deepseek-ai/dsh-cua-animations` | 操作动画 |

`ctx.computerUse` 是独占注册位：同一 profile 只能有一个提供方。旧版 wrapper 的 `computer-use` / `computer-use-cua-driver-native` 两行曾与 `cua-provider-registry` 抢同一个服务，先注册的一方占位，另一方报 `service "computerUse" has been registered`，整条 cua 链因此不激活，客户端看到 `Service "cuaAccess" is unavailable`。两行已从 wrapper 移除；旧 profile 残留的这两段 insert 与两个旧直接依赖由 `cua-legacy.mjs` 在安装/构建时自动清理（见「卸载」）。旧依赖本身还必须从 profile 依赖中移除并由 pnpm 重新安装：`0.2.2-alpha.2` 的旧原生 provider 会把 `@deepseek-ai/dsh-mcp-client@0.2.2-alpha.2` 提升到 profile 顶层，盖住运行时的 `0.3.0-rc.2` 副本，导致新建会话报 `McpClient.McpClientHost is not a constructor`。

### 启用

Computer Use 的开关是 profile `cordis.patch.yml` 中顶层 `- id: ui-cua` 覆盖行的 `config.enabled`：插件页「插件 → 内置插件配置 → 自动电脑操作」开关会把它写为 `true` 或 `false`。自 `dsh-v0.4.1-alpha.1` 起上游默认值改为 `true`，因此全新或未覆盖的 profile 默认开启；同一行的 `config` 还保存权限页偏好（`blockSystemInput`、`blockPreview`、`blockAnimations` 等），开关只改 `enabled`。Windows 上 `cua-windows.mjs` 只做迁移与清理，不再写入或改写 `enabled`，保留已有 `ui-cua` profile 配置；非 Windows 平台同样由用户在面板中开启或关闭。

旧选择方式（`dsh.profile.bundles` 里的 `@deepseek-ai/dsh-cua-bundle`）已退役：运行时在加载 profile 时调用 `migrateCuaBundle`（`packages/boot/app-boot/src/migrate-cua.ts`），把选中的旧 bundle 从 `bundles` / `dependencies` 移除，并在 `ui-cua` 覆盖未设 `enabled` 时补 `enabled: true`；`cua-windows.mjs` 在 Windows 上做同样的清理（不再补写 `enabled`，该默认值已由上游提供）。`cua_*` 工具面与截图附件的行为不变。

### Windows 的原生 helper

`@deepseek-ai/dsh-cua-windows` 需要原生 helper `dsh-cua-windows.exe`。自 `0.2.3-alpha.4` 起官方 npm 包自带该二进制：`npm pack` 后可见 `native/bin/win-x64/dsh-cua-windows.exe`（`0.2.3-alpha.3` 的 tarball 只有 38 个文件、约 170 KB，alpha.4 是 78 个文件、约 5 MB），provider 的 `prepareNativeExecutable` 在没有 `helperPath` 覆盖时按包根目录解析它；桌面打包产物也把它放在 `resources/app.asar.unpacked/.../native/bin/win-<arch>` 下（`nativeExecutablePath` 把 `app.asar` 改写成 `app.asar.unpacked`）。更早的 npm 包不含该二进制，本仓库当时用 `cua-windows.mjs` 以 .NET 10 SDK 从子模块源码构建，产物放在 `<DSH_HOME>/cua/win-<arch>`，并把 `cua-windows` 行的 `config.helperPath` 指向它。

`cua-windows.mjs` 仍会移除它早先写入的 `helperPath` 覆盖。移除是必要的：那份 helper 由更早的 provider 修订编译，当前运行时用新参数（`--connect-timeout-ms`、`--grace-ms`）启动它，协议与参数都对不上。只删除等于 `<DSH_HOME>/cua/win-<arch>/dsh-cua-windows.exe` 的值，操作者自己指定的其它 helper 保留；覆盖是该行唯一键时整行一并删除，避免留下空的 loader 条目。

`npm run build` / `npm run install:plugins` / `npm run build:desktop` 都会跑这个脚本（desktop profile 归 Electron 应用所有，改动要在应用关闭时进行）。也可以单独执行：

```powershell
$env:DSH_HOME = '<runtime-root>\.dsh'
$env:DSH_PLUGIN_PROFILE = 'web'      # 或 desktop
node plugins/harness/cua-windows.mjs
```

### 升级检查点

每次升级 harness 后复核（升级记录里也要提醒主人）：

1. `@deepseek-ai/dsh-cua-windows@<version>` 的 npm 包是否携带 `native/bin/win-<arch>/dsh-cua-windows.exe`（解包 tarball 验证，不能只看 `files`）。
2. 桌面打包产物里是否自带该 helper（`desktop/resources/app.asar.unpacked/.../native/bin/...`）。
3. 上游 `cua.patch.yml` 的 `ui-cua` 行与 `cuaEnabled` 能力门控是否仍存在、`ui-cua.enabled` 的默认值是否仍为 `true`（`@deepseek-ai/dsh-cua` 的 Config 为 `Schema.boolean().default(true).volatile()`；若不是 `true`，再考虑让 wrapper 重新写入开关）。

第 1、2 条在 `0.2.3-alpha.4` 已成立；若将来某次发布又漏装该二进制，重新引入本地构建段，并把检查点前移到构建前校验。

缺少 helper 时提供方激活失败，症状同样是 `cuaAccess` 不可用。

### 已知限制

- **每个部署一次只启用一个桌面提供方**（`ctx.computerUse` 独占注册）。
- **需要桌面权限**：向启动 DSH 的应用授予屏幕录制 / 辅助功能等权限；npm 安装本身不授权。
- **共享桌面**：取消的调用可能已投递输入，重试前必须重新查看状态。
- macOS 无头 Node host 上光标叠加层操作可能返回 `facility_unavailable`（截图与后台输入仍可用）。
- 系统鼠标与键盘输入默认关闭，需在 Computer Use 面板中打开或把 `ui-cua` 的 `blockSystemInput` 设为 `false`。

## Side conversations（侧栏对话）

官方实验性的客户端插件 `@deepseek-ai/dsh-client-ui-sidechat`：给输入框加 **`/side`** 命令，从当前对话最后一个已完成回合分支出子对话，并在右侧栏以 tab 打开继续对话。默认组合不含它、插件页也没有条目，所以只能由命令行或本仓库的安装流水线装上——`sidechat.mjs` 就是这一步。

### 安装内容

| 项 | 位置 | 说明 |
| --- | --- | --- |
| `@deepseek-ai/dsh-client-ui-sidechat@0.4.1-alpha.1` | web / desktop profile | `/side` 命令、`sidechat` 资源提供者与右侧栏 tab 类型；Host 半提供 `sidechat.fork` / `sidechat.archiveUnused` Remote 与 `sideConversations` 投影，向来源会话追加一条 `plugin:client-ui-sidechat/forked` 记录 |

精确 pin `0.4.1-alpha.1`，与 pinned 的 `dsh-v0.4.1-alpha.1` 运行时配套；pin 随 harness 升级流程同批改写。

侧栏对话包含右侧栏开始页的「侧边对话」入口卡片、消息选区悬浮胶囊里的「侧边对话」操作、`sidechat.new` 快捷键（Windows 为 `Ctrl + Alt + S`）与未产生任何消息就关闭 tab 时的静默归档。bundle patch 与 `ui-sidechat` 行未变，本 wrapper 除 pin 外无需改动。

自 `0.2.3-alpha.4` 起该包不再是「惰性 Host 入口」：分叉改由 Host 自己的 `sidechat.fork`
Remote 完成（在 Host 观察到的最后一个已结束回合处切分、写 `origin: 'side'` 与
`parentSession`），来源会话面板据此列出侧栏对话；客户端因此新增
`dsh-client-ui-session-panel` / `dsh-client-ui-session-status` / `dsh-api-remotes` 的注入，
Host 半新增 `dsh-agent` / `dsh-session` / `dsh-session-store` / `dsh-session-query` 的精确
peer，均由 base 与 web-app 组合提供。

### 挂载

包声明 `dsh.bundle.patch`：`dsh plugin add` 把它 reconcile 进 profile 的 `dsh.profile.bundles`，bundle 层在 Web 各层之后插入 `ui-sidechat` 行；`sidechat.mjs` 不传 `mount`、也不写手工 insert（重复挂载会得到 `duplicate loader entry id`）。

### 使用时

```powershell
npm run install:plugins        # 或 npm run build / npm run build:desktop
```

重启后：

- 输入框命令菜单出现 `/side`；命令始终被消费，输入的 `/side` 不会作为消息发给模型。
- 子对话记录 `origin: 'side'`，左侧栏不列出；每次 `/side` 各建一个，在侧栏对话里再 `/side` 是并列的新 tab 而不是嵌套。
- 空白会话或仍在第一个回合的会话提示没有已结束的轮次；子智能体会话提示不能创建侧栏对话。
- 侧栏 tab 属于当前窗口；关闭 tab 后左侧栏没有重新打开的入口，但 Session 与历史仍在磁盘上。

## 使用

```powershell
npm run install:plugins        # 或 npm run build
```

重启后：

- **Agent Teams**：随 web-app 组合内置（`ui-agent-team` 行），无需插件页开关；旧「智能体团队」
  开关与对应 bundle 已退役。新会话的预设选择器由官方 preset 决定，本仓库不派生 preset；
  内置 Team 组合的具体工具面以实际运行为准（见本文「Agent Teams」一节）。
- **Auto review（自动权限模式）**：在插件页开启「自动权限模式」（英文 Auto permission
  mode）后重启，再在当前会话权限选择器（composer 旁的「访问模式」菜单，或
  `/permission` slash 选择器）中选择带 `EXP` 角标的 `Auto`，在确认对话框中确认后
  启用；直接键入 `/permission auto` 也构成明确同意。
- **Auto review 审查模型**：随官方 Auto review 内置，默认跟随主模型（`config.model`
  的 `primary`）；在「插件 → 自动权限模式 → 设置」中可选择主模型、辅助模型或其他
  提供方、模型，并设置推理等级（`config.reasoningEffort`）。
- **Browser Use (Playwright MCP)**：安装后即随组合挂载（无二次开关），重启后工具以
  `mcp__playwright-mcp__<tool>` 出现；是否对模型可见还取决于工具目录装配与模型
  路由是否支持图片输入。
- **Computer Use（内置插件）**：随 `@deepseek-ai/dsh-web-app` bundle 内置，`ui-cua.enabled`
  自 `dsh-v0.4.1-alpha.1` 起默认 `true`，Windows 上 `cua-windows.mjs` 只做迁移与清理、
  不再改写开关；如曾在插件页「内置插件配置 → 自动电脑操作」关闭过，按原有 profile
  覆盖保持关闭，重新开启后重启生效。工具以 `cua_*` 出现；前提是支持图片输入的模型路由 +
  附件存储，并向启动 DSH 的应用授予桌面权限。
- **侧栏对话**：安装后即随组合挂载（无二次开关），composer 输入 `/side` 即从最后
  一个已完成回合分支出侧栏对话；子对话在右侧栏 tab 打开，左侧栏不列出。

## 已知限制

- **Agent Teams 已随 web-app 组合内置**（`ui-agent-team` 行），旧的实验 bundle 已
  retired、不再加载；本仓库不安装它、不派生 preset，也不代为把某个预设设为默认
  （`agentPresets.default`）。此前记录的「实验 bundle 与官方 preset 的 delegation
  工具错配」只属于那个已退役的 bundle；内置 Team 组合的工具面以实际运行为准，本仓库
  不做假设。
- **Auto review 是实验功能、需在插件页开启**。它不是确定性安全边界：每次受审查的
  回复额外产生审查模型请求并增加延迟，模型分类可能误放行或误拒绝；不提供豁免、缓存
  grant、可配置策略或重试。审查失败时有人值守的会话会向用户询问一次，无人可问才失败。
  关闭插件（移除该层）后，存活的 Auto 会话被迁移到 Workspace write（无法收窄沙箱时迁到
  Full access）；重新开启只恢复选项，不把存活会话切回 Auto。加载要求 profile 的
  `permission` 行同时配置 `workspace-write` 与 `danger-full-access`。
- **旧 Auto review 模型覆盖已退役**：`dsh-auto-review-model` 不再是本仓库插件；
  旧 profile 的残留由 `auto-review-legacy.mjs` 自动清理，清理后审查模型由官方
  `auxiliary-model-auto-review` 偏好决定。
- **侧栏对话的 tab 是窗口本地的**：打开的子对话属于当前窗口保存的右侧栏布局，连接
  同一 Host 的另一个窗口不显示；关闭 tab 后左侧栏没有重新打开的入口，Session 与历史
  仍在磁盘上。

## 卸载

在插件页关闭「自动权限模式」开关：开关把该 bundle 从 profile 的
`dsh.profile.bundles` 移除，该层在下次启动时不再加载。Agent Teams 没有开关（已内置）；
profile 里若还留着退役的 `@deepseek-ai/dsh-experimental-agent-team-profile` 条目，直接从 `dsh.profile.bundles` 删除即可。本 wrapper 不向 patch 层写入 preset 声明，因此没有额外的清理步骤。

旧版自研 `dsh-auto-review-model` 模型覆盖插件已从本仓库删除。旧 profile 若仍有它的
依赖、bundle 选择、node_modules 链接或 `cordis.patch.yml` 覆盖，`auto-review-legacy.mjs`
会在下次 `npm run install:plugins` / `npm run build` / desktop 插件安装时自动删除；
不再需要手动 `dsh plugin --profile web remove dsh-auto-review-model`。

侧栏对话从 profile 卸载：

```powershell
dsh plugin --profile web remove @deepseek-ai/dsh-client-ui-sidechat
```

bundle 层随依赖移除；已创建的侧栏 Session 仍保存在磁盘上（左侧栏不列出）。

Browser Use 从 profile 卸载：

```powershell
dsh plugin --profile web remove @deepseek-ai/dsh-browser-use
dsh plugin --profile web remove @deepseek-ai/dsh-experimental-browser-use-playwright-mcp
```

**Browser Use 的两行 insert 是手工挂载，`dsh plugin remove` 不会清理** —— 需手动删除
`.dsh/profiles/web/cordis.patch.yml` 里 `id: browser-use`、`id: browser-use-playwright-mcp`
两行（提供方行含 `config`），否则重启会报错误（entry 对应的包已不存在）。
若要从本仓库安装流水线中整体去掉某个插件，删除 `install.mjs` 中对应的 loader 行即可。

Computer Use 是内置插件，关闭插件页「内置插件配置 → 自动电脑操作」开关即可（即把 profile
`cordis.patch.yml` 中 `ui-cua` 的 `enabled` 置为 `false`）；旧的 `@deepseek-ai/dsh-cua-bundle`
选择在 rc.2 已退役，由运行时迁移或 `cua-windows.mjs` 清理。从旧版 wrapper 升级上来的 profile
可能还留着 `computer-use` / `computer-use-cua-driver-native` 两段手工 insert，以及
`@deepseek-ai/dsh-computer-use` 与 `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native`
两个直接依赖：`cua-legacy.mjs` 会在下次 `npm run install:plugins` / `npm run build` / desktop
插件安装时自动删除它们；两行手工 insert 会与内置的 `cua-provider-registry` 抢同一个
`computerUse` 服务（报 `service "computerUse" has been registered`），旧依赖则会把
`@deepseek-ai/dsh-mcp-client@0.2.2-alpha.2` 提升到 profile 顶层、导致新建会话报
`McpClient.McpClientHost is not a constructor`。需要手动处理时仍可执行：

```powershell
dsh plugin --profile web remove @deepseek-ai/dsh-computer-use
dsh plugin --profile web remove @deepseek-ai/dsh-experimental-computer-use-cua-driver-native
```

并手动删除 `.dsh/profiles/web/cordis.patch.yml` 里 `id: computer-use` 与
`id: computer-use-cua-driver-native` 两行。

## 约束

- `DSH_HOME` 缺省 `<runtime-root>/.dsh`，只写该目录；**从不写官方 preset 安装目录**。
- 幂等：重复执行结果一致（npm 安装由 `dsh plugin add` 去重）；profile 已按精确版本
  装好且挂载完整时，`installNpmPlugin` 直接跳过该包的安装，`npm run rebuild` /
  `DSH_PLUGIN_REBUILD=1` 可强制重装。
- 依赖 `scripts/plugin-install.mjs` 的共享流水线：Browser Use 与侧栏对话的 npm 包经 `installNpmPlugin` 安装；`cua-legacy.mjs` 只做旧 Computer Use 安装迁移（按 id + 包名删除两段 insert，并用 `dsh plugin remove` 清除两个旧直接依赖，通过 `removeProfileDependencies` 共用 profile/CLI carrier 选择）；`auto-review-legacy.mjs` 用同一机制清除旧 Auto review 模型覆盖插件的依赖、bundle 选择与 profile patch 块，并移除残留的 node_modules 链接/`.ignored_dsh-auto-review-model` 目录；`scripts/dsh-gui.mjs` 与 `scripts/desktop.mjs` 还会在兼容性扫描和其余 wrapper 之前先执行它，避免旧 `link:` 依赖指向已删除目录时拖住第一次 pnpm 操作。Computer Use 是 web-app bundle 的内置部分，`cua-windows.mjs` 只迁移旧 bundle 选择并清理旧的 helper 覆盖（`ui-cua.enabled` 默认 true，不再写入）；每个 installer 也可单独运行。Browser Use 是唯一用显式 `mount` 的 wrapper（服务/提供方均为普通 npm 依赖、不声明 `dsh.bundle.patch`），写入两行 insert（提供方行带 `config`）。侧栏对话声明 `dsh.bundle.patch`，由 bundle 层自挂载，不写手工 insert。Auto review 本体不经过共享流水线：它是 dsh 安装随附的官方可选 bundle，只由插件页开关写入 `dsh.profile.bundles`；Agent Teams 已由 web-app 组合内置，不需要安装。`DSH_PLUGIN_SKIP=<wrapper id>` 因此对 cua-legacy、auto-review-legacy、browser-use、cua-windows 与 sidechat 生效；`DSH_PLUGIN_FORCE_INSTALL=1` 反过来强制安装。
- Browser Use 与侧栏对话的 npm 包都不传 `exempt`：两个 Browser Use 包与侧栏对话包随 harness 固定为 `0.4.1-alpha.1`，其 `@deepseek-ai/dsh*` peer 被 `dsh-v0.4.1-alpha.1` 的准入闸门接受；例外只用于上游尚未适配当前运行时的包（见 `plugins/README.md`）。
