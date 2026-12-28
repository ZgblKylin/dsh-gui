# harness 升级：dsh-v0.4.0-alpha.1 → dsh-v0.4.0-rc.1

本文件记录把工程基座 `deepseek-harness` 从 `dsh-v0.4.0-alpha.1` 推进到 `dsh-v0.4.0-rc.1` 的适配改动与阶段一验证结果。验证在仓库内 worktree `.staging/dsh-gui`（工作分支 `staging/verify`）完成，主分支与主工程 profile 未改动；阶段二合并需用户明确审批。

## 目标修订与发布状态

| 项 | 旧修订 | 新修订 | npm |
| --- | --- | --- | --- |
| deepseek-harness | dsh-v0.4.0-alpha.1（`e018ed8b99`） | **dsh-v0.4.0-rc.1**（`a27af8b2726eccfcbdbffc1c79b5100248bb81bc`，远端默认分支 `origin/master` 最新 tag） | `@deepseek-ai/dsh@0.4.0-rc.1` 已发布；dist-tags `latest=0.3.0-rc.5`、`next=0.4.0-rc.1`、`alpha=0.4.0-alpha.3` |
| 官方 provider 家族（browser-use / playwright-mcp / sidechat） | 0.4.0-alpha.1 | **0.4.0-rc.1** | 三个包均已发布 `0.4.0-rc.1`，peer 与 rc.1 配套 |

`harness.json` 保持 `{"runtime":"npm","version":null}`。

## 上游要点与本仓库影响

- rc.1 相对 alpha.1 跨过 alpha.2、alpha.3 与 rc.1：上游新增 `@deepseek-ai/dsh-client-commands`、`dsh-client-input-trigger`、`dsh-session-search`、`dsh-session-search-sqlite` 等内置包，并在官方 base / web-app bundle 内自行加入 session search、input trigger、client commands 行；官方内置与可选 bundle 集合没有增删改名，本仓库 wrapper 无需新增安装项。
- 公开破坏性变更包括移除 unary `session/search` Remote 端点、调整 compaction 阈值。10 个 in-tree 包不调用该端点或相关 compaction 路径。Cordis timer 服务迁移到 `std:timer`、Agent 创建迁移到 `ctx.agents`、workspace files 使用显式 hostId、workspace session-stop 改为 id 列表、Conversation 滚动标记与 transcript 宽度变化等升级指南涉及的 API，本仓库插件均未使用。
- client commands 服务定义、LLM 类型映射迁移到 `@deepseek-ai/dsh-llm/types` 等变化由官方 web-app bundle 与现有本地写法覆盖：`quick-assistant` 已使用 `/types`，`ai-update`、`connection-compat` 等现有服务/事件/Remote 调用点在 rc.1 源码中仍存在。未发现需要改写运行逻辑的 in-tree 插件，兼容性由随后的 `build:desktop`、组合检查、真实 WebUI 与 Desktop 加载继续确认。
- `scripts/desktop.mjs` 的既有 8 个源文件补丁、15 个锚点在 rc.1 各恰好命中一次；`cua-windows.mjs` 仍匹配 web-app 的 `ui-cua.enabled`，官方三包仍为 0.4.0-rc.1 精确 pin。本次没有新增或删除插件屏蔽项。

## 适配改动

| 文件 | 改动 |
| --- | --- |
| `deepseek-harness`（子模块指针） | `e018ed8b99` → **`a27af8b272`（dsh-v0.4.0-rc.1）**；子模块内无本地改动或提交 |
| `plugins/harness/browser-use.mjs`、`sidechat.mjs`、`README.md` | 两个 Browser Use 包与 sidechat 的精确 spec、注释、peer/挂载说明由 0.4.0-alpha.1 改为 0.4.0-rc.1；wrapper 逻辑与显式 mount/bundle 自挂载方式不变 |
| `plugins/commandcode-provider/install.mjs` | 删除过期 `exempt`：0.21.6 的 `engines.dsh` 已包含 `>=0.4.0-alpha.1 <0.4.1-0`，准入闸门用它接受 rc.1；注释仍记录其 dsh peers 只枚举到 alpha.1 的残余风险 |
| `plugins/deep-whale/install.mjs` | 删除两套皮肤的 `exempt`/原因常量并更新说明：窗口选中的 0.4.0-alpha.1、latest 0.4.0-rc.1 的三包均自行接纳 rc.1 |
| `plugins/plugin-market/install.mjs` | 删除过期 `exempt` 与 1.88.8/1.88.10 旧说明：窗口选中的 dshmarket 1.89.0 与 latest 1.89.1 均以 `engines.dsh >=0.1.0-rc.7` 接纳 rc.1 |
| `plugins/dsh-pause/install.mjs`、`skill-mcp-center/install.mjs`、`dsh-you-should-know/install.mjs` | 保留针对窗口选中版本的 `exempt`，把原因与注释更新到 rc.1 和真实版本：dsh-pause 0.1.11（latest 0.1.12 已兼容但未过窗）、skill-mcp-center 0.8.4（latest 0.8.5 已兼容但未过窗）、dsh-you-should-know 0.1.0（尚无兼容新版）；仍按精确包版本+精确运行时版本授予 |
| `plugins/dsh-opencode-go/install.mjs` | 实装窗口已放行 0.7.12，其 `engines.dsh` 含 `>=0.4.0-alpha.1 <0.5.0-0` 并接纳 rc.1，故删除临时 `exempt` 并更新说明到窗口选中 0.7.12/latest 0.7.14 |
| `plugins/dsh-pet/install.mjs`、`ds-harness-remote/install.mjs`、`dsh-web-ui/install.mjs` | 同步当前版本/peer 区间说明（dsh-pet 0.4.14 为 8 条无上界 dsh peers；ds-harness-remote 0.6.12；dsh-web-ui 三包 0.4.38 的 peer 覆盖 rc.1），无需 `exempt` |
| `plugins/README.md` | 更新当前 pinned runtime、官方 pin、第三方窗口选中版本、peer/准入状态与四项临时豁免的事实说明；保留 Auto review 自 alpha.1 引入等历史说明 |
| `plugins/connection-compat/dsh-connection-compat/index.js`、`README.md` | 将 `admit()` 拒绝结果说明补齐为 401、403 或 503（实现原已透传，仅同步文档） |
| `scripts/desktop.mjs`、`scripts/desktop.test.mjs` | worktree 验证环境适配：进程保护由全局 image name 改为仅当当前 runtime root 落位的 `DeepSeek Harness.exe` 路径在运行时才拒绝插件步骤，避免运行中的主工程实例误拦 worktree；查询失败时保守拒绝。同时修正 `buildQuickAssistantHost` 把 `resolveCargo()` 的 `null` 误判为“cargo 不存在”的问题（`null` 也代表可用 bare cargo），改为探测可用性，随后成功构建 overlay host。补两项路径匹配/规范化测试，全部脚本测试见下 |
| `AGENTS.md` | 按 rc.1 实际目录补全 `cli-config-examples/`（新增 `session-control.overlay.yml`、`team-mode.yml` 与 mcp-memory 详情），精确化 `subsystems/` 的生成 API 小节说明；`docs/official` 18 条链接原样可用 |

## 验证命令与结果

所有会安装或写 profile 的验证命令均在 worktree 内执行，显式设置 `DSH_HOME=E:\Git\dsh-gui-home\dsh-gui\.staging\.dsh`、`DSH_GUI_ROOT=<worktree>`、`DSH_GUI_RUNTIME_ROOT=E:\Git\dsh-gui-home\dsh-gui\.staging`，并清除宿主主实例导出的 `DSH_PROFILE*`、`DSH_SESSION_ID`、`DSH_INSTALL_DIR`、`DSH_NODE_EXECUTABLE`、`DSH_WEB_URL`、`DSH_SHELL`、`ELECTRON_RUN_AS_NODE`。旧 `.staging/.dsh` 是更早版本留下的运行时状态（store 指向 `E:\.pnpm-store`，仍带退役 Auto review link），已原样重命名为 `.staging/.dsh.pre-rc1-20261227` 作为可回退备份，本轮改用全新 `.staging/.dsh` 验证。按 staging 文档将本轮构建的 staging 可执行文件恢复为 Medium 完整性后再启动 GUI。

1. `npm run test:scripts`：**79 pass / 0 fail**；含新增 Desktop 进程路径匹配的 `scripts/desktop.test.mjs` 7 pass / 0 fail。12 个修改的 wrapper 均通过 `node --check`；`git diff --check` 无问题。
2. worktree 内 `npm run build:desktop`（完整入口，无 `--skip-*`）：**退出码 0**，日志 `.staging/build-desktop-4.log`。源 `a27af8b272` / `0.4.0-rc.1`；8 个 `SOURCE_PATCHES` 应用后全部还原；`.staging/desktop` 落位 8032 文件、1.10 GB，入口 `DeepSeek Harness.exe` 235.1 MB，`dsh-gui-desktop.exe` 234496 B，tabs view 已落位，`dsh-quick-assistant.exe` 11.8 MB 已编译（cargo release）；21 个插件安装脚本全部完成并写入 desktop profile，`bundles: 0 re-registered`（结束时全部 `dsh.bundle.patch` 依赖已登记）。最终 desktop profile 27 个依赖、25 个 bundle；官方三包均 `0.4.0-rc.1`，其余窗口选版与适配表一致。日志无 `ERR_PNPM`、加载异常、命令非零退出。构建仍有上游第三方警告（NuGet `NU1903` System.Text.Json 已知漏洞公告、跨平台包跳过警告、pnpm deprecated/peer 警告），未阻断构建。
3. web profile 同步：`build:desktop` 的插件步骤只写 desktop profile，因此使用其落位的 rc.1 CLI 作 carrier，直接对全新 web profile 重跑 `plugins/*/install.mjs`（`DSH_PLUGIN_PROFILE=web`、`DSH_PLUGIN_MIN_AGE=0`，日志 `.staging/web-plugins-install.log`），21 个 wrapper 均退出 0；web profile 26 个依赖、23 个 bundle，官方三包均 rc.1，三个预期临时例外写入 `compatibility.json`。
4. `dsh.cmd --profile web --dump-config`（落位 rc.1 CLI）：**退出码 0**，1509 行 / 55343 字节（`.staging/dump-config-web.log`），无 `duplicate loader entry id`、未找到、加载失败或模块错误。用同一 CLI 对 desktop profile 执行 dump 被其保留 profile 守卫拒绝（`profile "desktop" is managed exclusively by the Electron application`），这是受管 profile 的预期边界；desktop 组合由成功安装、bundle reconcile 与下面真实 Desktop 加载验收。
5. **WebUI 加载验收**：分配空闲回环端口 `65487`，以落位 rc.1 CLI 启动 worktree Web 后端（`--profile web --host 127.0.0.1 --port 65487 --no-open`，日志 `.staging/webui-backend.log`），经带 token URL 用 Playwright 打开真实页面：标题 `DSH 本地构建`，版本串 `0.4.0-rc.1-a27af8b-dirty`；通过预览版说明后会话主界面、默认工作区与新会话已创建，关闭开始使用引导后 composer 与模型选择可见；点击左侧「插件」，已安装列表显示官方/in-tree/第三方插件，展开后界面正常，未出现插件或组合加载失败，也无错误覆盖层。渲染控制台 5 条 error 仅来自插件外部功能：`ds-harness-remote` 的 `/__remote/lan-status` 404（1 条）与 `dshmarket` 对 `https://dsh-market.com/api/telemetry/event` 的 CORS/ERR_FAILED（4 条）；后端日志另有 `ds-harness-remote` 未配置账号的 `ACCOUNT_AUTH_REQUIRED` 警告。验收结束关闭浏览器/后端，确认 65487 无监听且无 staging 进程。
6. **Desktop GUI 启动运行验收（含工具限制）**：以 worktree 自身 `DSH_HOME`、独立 `--user-data-dir=.staging/.tmp/desktop-verify-rc1b`、`--no-sandbox --disable-gpu --remote-debugging-port=9334` 启动落位 `.staging/desktop/DeepSeek Harness.exe`；其 desktop-host 使用 `--host 127.0.0.1 --port 0` 由系统分配空闲回环端口（与主实例隔离）。CUA `getCapabilities`/`listApps` 正常并能看到 staging exe 作为独立运行应用，但对 staging 应用调用 `getApp` 时审批请求超时未获授权，未取得 CUA 窗口控制句柄；没有擅自重试。按上次升级记录的降级方式，使用原生 Win32 `Get-Process`/`PrintWindow` 读取真实窗口，以 Playwright Core 连接该实例自身的 CDP 端口交互并核对渲染状态：
   - 首次落位应用欢迎窗口可见（616×708，Dark 欢迎页，按钮「登录」「添加 API Key」）；通过 CDP 点击「添加 API Key」进入 API Key 引导，再点「稍后配置」，欢迎窗口关闭，主窗口成为 `DSH 本地构建`（1296×828），标题栏标签行显示 `应用 / 编辑 / 本机 / +`，侧栏、工作区、新会话、composer、模型选择与桌宠等正常渲染，版本串 `0.4.0-rc.1-a27af8b-dirty`。
   - 点击左侧「插件」后真实窗口切换到插件页，显示已安装插件列表（含 dsh-ai-update、dsh-auto-update、command-code、dsh-desktop-tabs、DS Harness Remote、插件市场、dsh-opencode-go、dsh-opencode-session、dsh-pause 等）与内置/实验性分组；页面文本无加载失败标记，CDP 连接期间无新增 console/page error，仅有隐藏的自动更新对话框 DOM（不可见），无错误覆盖层。原生截图见 `.staging/evidence-desktop-01-window.png`、`02-api-key.png`（过渡瞬时双影）、`03-ready.png`、`04-plugins.png`。验收后已关闭 staging 主进程及其 quick-assistant 等子进程，staging 进程数和 9334 监听均为 0，主实例未受影响。
   - 同机首次用默认 GPU/sandbox 设置启动 staging 应用时 renderer 崩溃（`ERR_FAILED` 加载 `dsh-app://app/` 并报 GPU persistent cache 占用）；改以上兼容性旗标后运行稳定。验收不发送任何 LLM 请求，也未读取或录入用户凭据。
7. `docs/official` 18/18 链接逐条穿透（10 个目录 `PSIsContainer=True`、8 个文件可读，无重解析点异常/悬空），无需重建；`AGENTS.md` 已按上述 rc.1 目录补齐示例说明。

## 屏蔽项与未决风险

- **未屏蔽任何 wrapper**，desktop WebUI/实际桌面均成功加载 21 个安装脚本的产物。`DSH_PLUGIN_SKIP` 未使用。fresh home 不含旧 staging 的未管理插件 `dsh-better-sidebar@0.33.0`，因此无需在本轮额外移除；旧 home 仅备份保留。
- **三个临时兼容例外**（精确包版本+精确 `0.4.0-rc.1`）：`dsh-pause@0.1.11`（六条 peer 上界 `<0.4.0-0`；latest 0.1.12 改为 `^0.4.0-rc.1` 但仍在 24h 发布窗口内）、`@max-null/dsh-skill-mcp-center@0.8.4`（三条 peer 上界 `<0.4.0-0`；latest 0.8.5 加入 0.4 线但仍在窗口内）、`dsh-you-should-know@0.1.0`（五条 peer 上界 `<0.3.0-0`，上游仅有该版本）。恢复条件：新版本过窗后重跑对应 wrapper 并删 `exempt`；ysk 等上游发兼容版。web/desktop 均加载无报错，但深度功能未逐项回归。
- **工具验收限制**：CUA `getApp` 未获授权超时，Desktop 的真实窗口操作改由原生 Win32 截图 + 该实例 CDP 完成；这不等同于已获得纯 CUA 授权。若你的验收严格要求 CUA 本人机交互，可在有审批时复验后再批准阶段二。另在 staging 会话环境中默认 GPU/sandbox 首次 renderer 崩溃，需上述兼容旗标才稳定运行；原因未进一步归因于 harness 或验证环境，属未决风险，主工程正常实例仍在运行。
- **第三方声明/功能风险**：`commandcode-provider@0.21.6` 的 `engines.dsh` 已接纳 rc.1，但枚举式 dsh peers 只到 alpha.1（准入闸门读取 engines.dsh，运行加载已验证）；`dsh-you-should-know@0.1.0` 的观察模型目录已知调用旧 Remote 方法而降级；`ds-harness-remote` 与 `dshmarket` 的账号/遥测外部错误仅网络外部功能，不是组合加载失败；桌面 remote-tab 对第三方未导出内部字段的反射、第三方插件深度功能没有逐项回归。
- **类型验证债务**：`opencode-session` 的 `pnpm-lock.yaml` 仍解析到旧 0.3 线类型用于开发期 typecheck，实际 rc.1 构建与 WebUI/Desktop 加载均成功；未以 rc.1 类型重新锁仓，未把它计为类型检查通过。
- **运行时/中间产物**：旧 staging home `.staging/.dsh.pre-rc1-20261227`（含旧测试凭据）、构建日志与截图均留在被忽略的 `.staging`，未提交、未清理；如不需要可另行删除。主仓库原有未跟踪 `plugins/harness/auto-review-model/` 旧产物原样保留未触碰。

## 阶段一结论与待审批

阶段一适配与记录提交到 `staging/verify`，worktree 工作区干净；主仓库仍在 `master` 的 `05d678d`、主工程 harness 子模块仍为 `dsh-v0.4.0-alpha.1`，未合并、未在主工程构建或安装。阶段一的功能证据齐全（最终完整构建退出 0、web dump 退出 0、WebUI 真实渲染/会话/插件页可用、Desktop 落位实例完成欢迎→主界面→插件页交互并已关闭），但存在上述 **CUA 授权超时改用原生+CDP留证** 与 **staging GUI 需要兼容旗标** 两项验证限制。等待用户审阅并明确审批后，才可执行阶段二：在用户停止运行中的 Desktop 实例后由用户合并 `staging/verify`、更新主工程子模块指针，并由用户在主工程运行 `npm run build:desktop` 完成实装；本会话不代跑主工程构建/安装。

## 后续调整：移除 commandcode-provider（2026-12-28）

用户后续要求不再安装 Command Code 提供方。此变更在已合入主线的 `staging/verify`（基于 `56f9d8b`）上完成：删除 `plugins/commandcode-provider/` 的 `install.mjs` 与 `README.md`，从 `plugins/README.md` 的安装方式列表、豁免总览、中文插件清单和 `dsh-gui-plugin-dev` skill 对照表移除其条目；历史升级记录不改写。

卸载按 `dsh-plugin-uninstall` 流程先在 staging 执行：落位 rc.1 CLI 分别执行 `dsh.cmd plugin --profile web remove '@mars-sea/dsh-commandcode-provider'` 与同一命令的 desktop 版本（desktop profile 的 node_modules 来自仓库根 `.pnpm-store`，运行时显式设置 `pnpm_config_store_dir` 与该绑定一致），均退出 0。随后 web/desktop 的 `package.json` 依赖与 `dsh.profile.bundles` 均无该包，profile 的 `node_modules/@mars-sea/dsh-commandcode-provider`、lockfile、`pnpm-workspace.yaml`、`cordis.patch.yml` 及 `compatibility.json` 中均无残留；`.staging/.dsh/gui/npm-installs.json` 与该缓存 `npm-latest.json` 中的包条目也已清除。未改动 harness home 级 patch/settings。

移除后的验证结果：`npm run build:desktop -- --plugins-only`（显式 staging `DSH_HOME`）退出 0，重放 **20** 个安装脚本，desktop profile 为 **26** 依赖、**24** bundle，未重新安装 commandcode，`bundles: 0 re-registered`；`npm run test:scripts` **79 pass / 0 fail**；`dsh.cmd --profile web --dump-config` 退出 0（1510 行），组合中无 `commandcode`/`llm-commandcode` 或加载错误。以空闲端口 `54556` 启动 worktree WebUI，真实打开后新建会话/插件页正常，已安装列表无 Command Code 提供方，无加载失败或错误覆盖层（截图 `.staging/evidence-webui-no-commandcode.png`；外部 Remote/Market 网络错误与上一轮相同）。已落位 Desktop 实例（复用 rc.1 产物，staging profile 已清理）也重新启动并通过原生截图 + CDP 交互检查：欢迎页可继续，主界面与插件页正常，展开完整已安装列表后 `hasCommandCode=false`，无新增错误（`.staging/evidence-desktop-no-commandcode-expanded.png`）；随后关闭 staging 主进程和 helper，端口无监听、无 staging 进程。

本次只删除安装入口并清理验证环境；没有新增自动卸载迁移脚本，未来构建由 wrapper 集合决定不再安装该包。主仓库保持 `56f9d8b` 未改动，尚需用户审批后把新的 `staging/verify` 提交合并回主分支；主工程已有 profile 的既有副本如需立即移除，应由用户在停止运行中的实例后执行受管 `dsh plugin --profile <profile> remove @mars-sea/dsh-commandcode-provider`（并清理其 `npm-installs.json` 记录），再由用户重新构建 `npm run build:desktop`，本会话不代为改动主工程 profile。
