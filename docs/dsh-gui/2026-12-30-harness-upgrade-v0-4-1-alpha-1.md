# harness 升级：dsh-v0.4.0-rc.1 → dsh-v0.4.1-alpha.1

本文件记录把工程基座 `deepseek-harness` 从 `dsh-v0.4.0-rc.1` 推进到 `dsh-v0.4.1-alpha.1` 的适配改动与阶段一验证结果。验证在仓库内 worktree `.staging/dsh-gui`（工作分支 `staging/verify`）完成，主分支与主工程 profile 未改动；阶段二合并需用户明确审批。

## 目标修订与发布状态

| 项 | 旧修订 | 新修订 | npm |
| --- | --- | --- | --- |
| deepseek-harness | dsh-v0.4.0-rc.1（`a27af8b272`） | **dsh-v0.4.1-alpha.1**（`c66d0951286d8351e85186dc50d660ae2703ba4c`，远端默认分支 `origin/master` HEAD，与最新 tag 一致） | `@deepseek-ai/dsh@0.4.1-alpha.1` 已发布；dist-tags `latest=0.4.0-rc.2`、`next=0.4.0-rc.2`、`alpha=0.4.1-alpha.1` |
| 官方 provider 家族（browser-use / playwright-mcp / sidechat） | 0.4.0-rc.1 | **0.4.1-alpha.1** | 三个包均已发布 `0.4.1-alpha.1`，peer 与新版运行时配套 |

`harness.json` 保持 `{"runtime":"npm","version":null}`，版本由子模块 `apps/cli/package.json` 读为 `0.4.1-alpha.1`。

## 上游要点与本仓库影响

- `session-modes`：内置「创造模式」`cordis` 预设被移除，`ptc` 成为默认的「智能体模式」（Agent Mode），`standard` 改名传统模式（legacy、默认隐藏）；未声明自定义 `cordis` 时它只是 `standard` 的别名。`dsh-ai-update` 原先显式选择 `cordis`，升级后会静默落到传统模式，因此改为选择 `ptc` 并同步提示词、tooltip 与文档。
- `cua-preset-tools` 与 `packages/computer-use/cua`：`ui-cua.enabled` 默认值由 `false` 改为 `true`，`cua.patch.yml` 的 `cua-runtime` 行变为 `@deepseek-ai/dsh-cua/runtime-group` 分组容器。`cua-windows.mjs` 原先强制写入 `enabled: true`，现改为只迁移旧 `@deepseek-ai/dsh-cua-bundle` 选择并清理旧 `helperPath` 覆盖，不再改写开关、保留已有 profile 配置。
- `auto-review-response-review`：Auto 模式改为按整条模型回复审查全部工具调用（`run_code` 连同内部调用一起审查）、默认跳过只含安全调用的回复、拒绝会停止整条回复；插件页名称改为「自动权限模式」，审查模型默认跟随主会话。文档已按新行为更新。
- 其他公开破坏性变更（`browser-binary-results`、`inbox-admitting-projection`、`deepseek-credential-sources`、`file-creation-mode`、Cordis fiber/bail 变更、`workspace-installation-directory`、`local-shell-providers`、`sidebar-text-preview`、`schedule-cleanup`、`pi-ai 1.12.0` 模型目录）经逐项核对，本仓库 in-tree 插件与 `src-tauri` 未调用受影响接口。
- `docs/official` 18 个链接逐条验证全部有效（10 个目录链接 `PSIsContainer=True`、8 个文件可读），无悬空或类型异常；`AGENTS.md` 的 `cli-config-examples/` 补齐新上游的 `native.patch.yml`。
- `scripts/desktop.mjs` 的 8 个源文件补丁、15 个锚点在新子模块中全部恰好命中一次；上游新增的 Electron 44.11.5 原生焦点补丁由打包链自动应用，与本仓库 `SOURCE_PATCHES` 独立。

## 适配改动

| 文件/模块 | 改动 |
| --- | --- |
| `deepseek-harness`（子模块指针） | `a27af8b272` → **`c66d095128`（dsh-v0.4.1-alpha.1）**；子模块内无本地改动或提交 |
| `plugins/harness/browser-use.mjs`、`plugins/harness/sidechat.mjs` | 两个 Browser Use 包与 sidechat 的精确 spec、注释由 `0.4.0-rc.1` 改为 `0.4.1-alpha.1`；sidechat 头部关于 Host 半的过时说明同步为 `sidechat.fork` / `sidechat.archiveUnused` / `sideConversations` 现状 |
| `plugins/harness/cua-windows.mjs` | 删除 `UI_CUA_ROW`、`flowMappingLines()`、`ensureUiCuaEnabled()` 及其调用，不再写入或改写 `ui-cua.enabled`；保留旧 bundle 选择迁移、旧 `helperPath` 清理、Windows-only 与 skip 行为 |
| `plugins/deep-whale/install.mjs` | 恢复 `SKIN_EXEMPT_REASON` 并给 `maid-atelier`、`orca-link` 两个皮肤传 `exempt`（0.4.0-rc.1 的 peer `>=0.4.0-rc.1 <0.4.1-0` 不接纳 0.4.1-alpha.1）；manager 的 `>=0.2.3-alpha.2` 无上界无需豁免 |
| `plugins/dsh-pause/install.mjs` | 窗口选中的 0.1.12 六条 peer 为 `^0.4.0-rc.1`，接纳 0.4.1-alpha.1，删除过期 `exempt` 并更新说明 |
| `plugins/skill-mcp-center/install.mjs` | 窗口选中与 latest 均为 0.8.5，peer 上界 `<0.4.1-0` 仍不接纳 0.4.1-alpha.1，保留 `exempt` 并更新到 0.8.5 / 0.4.1-alpha.1 |
| `plugins/dsh-you-should-know/install.mjs` | 保留 `exempt`，pinned runtime 与原因文案更新为 `dsh-v0.4.1-alpha.1` |
| `plugins/dsh-opencode-go/install.mjs` | 窗口 0.7.15（latest 0.7.16）以 `engines.dsh` 接纳新版，无 exempt；记录 0.7.15 的 `@deepseek-ai/cordis`/`schemastery` 旧 peer 区间残余风险（非 dsh peer 不进准入闸门） |
| `plugins/dsh-pet/install.mjs`、`plugins/ds-harness-remote/install.mjs`、`plugins/dsh-web-ui/install.mjs`、`plugins/plugin-market/install.mjs` | 更新窗口选中版本与准入事实：dsh-pet 0.4.14（latest 0.4.15）、ds-harness-remote 0.6.13、`@linxin666` 三包 0.4.41（latest 0.4.44）、dshmarket 1.89.1（latest 1.89.3），均无需 exempt |
| `plugins/ai-update/dsh-ai-update/src/client/index.ts`、`README.md`、`docs/README.md` | 常量改为 `AI_UPDATE_PRESET_ID = 'ptc'`，`agentPresets.select(sessionId, 'ptc')`；注释、错误消息与文档由创造模式（cordis）改为智能体模式（ptc） |
| `plugins/auto-update/dsh-auto-update/src/client/ai-prompt.ts`、`dialog.ts` | 提示词 `AI_UPDATE_WORKSPACE_NOTE`、头部注释与 3 处 tooltip 由创造模式改为智能体模式（ptc） |
| `src-tauri/ui/app.js`、`README.md` | 2 处 tooltip 与 `openChangelog` 上方注释更新为智能体模式（ptc）；根 README 的 AI 更新说明同步 |
| `docs/dsh-gui/update-check.md`、`desktop-auto-update.md`、`desktop-app.md` | AI 更新当前流程更新为选择 `ptc`；桌面文档补充上游 Electron focus patch 说明 |
| `plugins/README.md`、`plugins/harness/README.md`、各插件 README（dsh-web-ui / dsh-opencode-go / dsh-pet / dsh-pause / dsh-you-should-know） | 更新 pinned runtime、窗口选中版本、peer / 准入与豁免事实；Auto review 段落改写为整条回复审查、安全调用跳过、错误码、权限配置要求与「自动权限模式」名称；Computer Use 段落更新默认开启与 wrapper 只迁移清理；修正归档设计文档链接与 sidechat 现状 |
| `docs/dsh-gui/dsh-pet-troubleshooting.md`、`ssh-remote-workspace.md`、`ssh-provider-vs-dsh-remote.md` | 当前 pinned 版本与包版本事实更新为 0.4.1-alpha.1 / 新窗口选版 |
| `.agents/skills/dsh-gui-preset-dev/SKILL.md` | 预设真源改指 `packages/bundle/web-app/presets/ptc.patch.yml`（智能体模式 `ptc`），说明 `standard` 为 legacy、`cordis` 仅兼容别名，移除已删除的 `cordis.patch.yml` 死链 |
| `AGENTS.md` | `docs/official` 的 `cli-config-examples/` 条目补入 `native.patch.yml`（headless 原生单工具输出 overlay） |

## 验证命令与结果

所有会安装或写 profile 的验证命令均在 worktree 内执行，显式设置 `DSH_HOME=E:\Git\dsh-gui-home\dsh-gui\.staging\.dsh`、`DSH_GUI_ROOT=<worktree>`、`DSH_GUI_RUNTIME_ROOT=E:\Git\dsh-gui-home\dsh-gui\.staging`，清除宿主主实例导出的 `ELECTRON_RUN_AS_NODE`、`DSH_PROFILE*`、`DSH_SESSION_ID`、`DSH_INSTALL_DIR`、`DSH_NODE_EXECUTABLE`、`DSH_WEB_URL`、`DSH_SHELL`。构建额外把 `TEMP`/`TMP` 钉到 `.staging/.tmp/build-temp`（见下文环境说明）。

1. `npm run test:scripts`：**79 pass / 0 fail**（日志 `.staging/test-scripts-v041.log`）。修改过的 `.mjs` / `app.js` 均通过 `node --check`；`cua-windows.mjs` 以临时 profile 干跑验证迁移、保留 `ui-cua.enabled: false`、清理旧 helper 覆盖与幂等，临时目录已清理。
2. worktree 内 `npm run build:desktop`（完整入口，无 `--skip-*`）：**退出码 0**，成功日志 `.staging/build-desktop-7.log`。源 `c66d095128` / `0.4.1-alpha.1`；8 个 `SOURCE_PATCHES` 文件全部应用并还原（`reverted 8 patched source file(s)`），`build:official` 两遍各 **12 passed, 0 failed**（97.28s / 76.50s）；electron-builder 26.17.0 打包完成；`.staging/desktop` 落位 8032 文件、1.10 GB，入口 `DeepSeek Harness.exe` 235.1 MB，tabs view module sha256 `f199d062333e…`，`dsh-gui-desktop.exe` 234496 B，`dsh-quick-assistant.exe` 11.8 MB；desktop profile 20 个插件脚本全部完成，`bundles: 0 re-registered`。最终 desktop profile **26 依赖 / 24 bundle**；官方三包均为 `0.4.1-alpha.1`，其余窗口选版与适配表一致；`compatibility.json` 中含 0.4.1-alpha.1 生效的 4 个精确包版本豁免（两个 deep-whale 皮肤、skill-mcp-center 0.8.5、dsh-you-should-know 0.1.0）。日志仅有上游第三方警告（NuGet `NU1903` System.Text.Json 已知漏洞公告、跨平台包跳过、pnpm deprecated/peer 警告）。
3. web profile 重建：旧 `.staging/.dsh/profiles/web` 绑定到 `E:\.pnpm-store` 且版本停留在 rc.1，直接重跑会报 `ERR_PNPM_UNEXPECTED_STORE`；按 `remove-tree` 安全删除该 profile 目录后，以落位新版 CLI 作 carrier（`DSH_PLUGIN_DSH_CLI=<landing>/resources/runtime/cli/bin/dsh.cmd`、`DSH_PLUGIN_PROFILE=web`、`DSH_PLUGIN_MIN_AGE=0`）重跑全部 20 个 `plugins/*/install.mjs`：**WEB_PLUGIN_FAIL=0**（日志 `.staging/web-plugins-install-v041b.log`）；最终 web profile **25 依赖 / 22 bundle**，官方三包均为 `0.4.1-alpha.1`，`compatibility.json` 含 0.4.1-alpha.1 生效的四个精确豁免。
4. `dsh.cmd --profile web --dump-config`（落位新版 CLI）：**退出码 0**，1349 行（`.staging/dump-config-web-v041.log`），无 `duplicate loader entry id`、缺失插件、加载失败或模块错误。
5. **WebUI 加载验收**：分配空闲回环端口 `60292`，以落位新版 CLI 启动 worktree Web 后端（`--profile web --host 127.0.0.1 --port 60292 --no-open`，日志 `.staging/webui-backend-v041.log`），经带 token URL 用 Playwright 打开真实页面：标题 `DSH 本地构建`，版本串 `0.4.1-alpha.1-c66d095-dirty`；通过预览版说明并关闭开始使用引导后，会话主界面、默认工作区、新会话、composer、访问模式与模型选择均可见；点击左侧「插件」并展开其余 10 项后，已安装插件列表（含侧边对话、技能浏览器、皮肤管理器、两个皮肤、插件设置、用量统计、dsh-you-should-know、`@max-null/dsh-skill-mcp-center` 等）渲染正常，无加载失败标记、无错误覆盖层。浏览器控制台 4 条 error 仅来自 `dshmarket` 对 `https://dsh-market.com/api/telemetry/event` 的 CORS/ERR_FAILED（外部遥测）；后端日志仅有 `ds-harness-remote` 未配置账号的 `ACCOUNT_AUTH_REQUIRED` 警告。验收结束后结束该实例，确认 60292 无监听、无 staging 进程。
6. **Desktop GUI 启动运行验收**：启动落位 `.staging/desktop/DeepSeek Harness.exe`，显式 `DSH_HOME=.staging/.dsh`、`DSH_GUI_ROOT=<worktree>`、`DSH_TABS_VIEW_MODULE=<worktree>/desktop/tabs-view/main.mjs`，独立 `--user-data-dir=.staging/.tmp/desktop-verify-v041`、`--no-sandbox --disable-gpu --remote-debugging-port=51775`；desktop-host 自身以 `--host 127.0.0.1 --port 0` 选择空闲端口（本次为 64042）。`cua.getCapabilities()` / `listApps()` 正常并列出 staging 应用，但对该路径调用 `cua.getApp()` 时审批请求 **APP_ACCESS_TIMED_OUT** 未获授权；按上次升级的降级方式使用原生 Win32 `PrintWindow` 截取真实窗口，并以该实例自身 CDP 端口交互与核对渲染状态：
   - 欢迎窗口出现（616×708，Dark 欢迎页，按钮「登录」「添加 API Key」，截图 `.staging/desktop-v041-01-window.png`）；通过 CDP 点击「添加 API Key」进入 API Key 引导（`.staging/desktop-v041-02-apikey.png`），点击「稍后配置」后欢迎页关闭，主窗口成为 `DSH 本地构建`（1296×828，`.staging/desktop-v041-03-ready.png`）。主窗口 DOM 显示版本串 `0.4.1-alpha.1-c66d095-dirty`、标题栏标签行（应用 / 编辑 / 本机 / +）、侧栏、工作区、新会话、composer、访问模式、模型选择与桌宠，`tabs view: installed for window 1` 已由主进程日志确认。
   - 通过 CDP 点击左侧「插件」后，主窗口切换到插件页（`.staging/desktop-v041-04-plugins-patched.png`），展开「其余 11 项」后列全 20 个已安装插件与内置/实验性分组（含「自动权限模式」），DOM 检查 `capturedErrors=[]`、`overlays=[]`、无加载失败文本（`.staging/desktop-v041-05-plugins-expanded.png`）；`desktop-gui-v041.out.log` 仅含 remote 账号警告，`desktop-gui-v041.err.log` 除 DevTools 监听外无错误。
   - 首次以后台重定向管道启动时，Electron 主进程因输出管道关闭触发 `EPIPE` 并显示 “JavaScript error occurred in the main process”；改为 `Start-Process` 文件重定向独立启动后错误消失，该弹窗与新版 harness 无关。验收后通过 CDP `window.close()` 关闭主窗口，确认无 staging 进程、51775 与 64042 无监听、主实例未受影响。

## 屏蔽项与未决风险

- **未屏蔽任何 wrapper**，web 与 desktop 都成功加载全部 20 个安装脚本的产物；`DSH_PLUGIN_SKIP` 未使用。
- **三个 wrapper 四个包通过临时兼容豁免**（精确包版本 + 精确 `0.4.1-alpha.1`）：`@smalltailqwq/dsh-client-ui-skin-maid-atelier@0.4.0-rc.1` 与 `...-orca-link@0.4.0-rc.1`（peer `@deepseek-ai/dsh >=0.4.0-rc.1 <0.4.1-0`，上游尚无 0.4.1 兼容版）、`@max-null/dsh-skill-mcp-center@0.8.5`（peer 末段 `>=0.4.0-alpha.1 <0.4.1-0`，latest 仍为 0.8.5）、`dsh-you-should-know@0.1.0`（五条 peer 上界 `<0.3.0-0`，上游仅有该版本）。恢复条件：上游发布兼容 0.4.1-alpha.1 的版本后重跑对应 wrapper 并删除 `exempt`。`dsh-pause@0.1.12` 已自行接纳，豁免已删除。web/desktop 加载无报错，但深度功能未逐项回归。
- **窗口选版与下一次构建**：`dshmarket` 1.89.2/1.89.3、`dsh-opencode-go` 0.7.16、`dsh-pet` 0.4.15、`@linxin666` 0.4.44 等仍在 24 小时 release-age 窗口内；本次实际选中 1.89.1、0.7.15、0.4.14、0.4.41。过窗后重新构建可能升级，需届时复核准入声明。`dsh-opencode-go@0.7.15` 的 `@deepseek-ai/cordis` peer 仍为 `~4.2.0 || ~4.2.2-alpha.3`、`schemastery` 为旧区间（0.7.16 才加入 `~4.3.1-alpha.1` / `~0.4.1-alpha.1`）；二者非 dsh peer，不进准入闸门，本次加载成功但属残余运行风险。
- **CUA 授权限制**：本次 CUA `getApp` 因审批超时未获授权，未取得 CUA 窗口控制句柄；真实窗口由原生截图 + 该实例自身 CDP 验证。若验收严格要求 CUA 本人机交互，需在用户批准 CUA 应用访问后复验。
- **构建环境约束**：`.desktop-build\pnpm-store\v11\projects` 的悬空 junction 会让 `pnpm run clean` 报 `ENOTEMPTY`（本次用 `cmd /c rmdir` 逐个解除后重跑）；`prepare:dsh` 在临时目录位于工作区外（`C:\Users\...\Temp`）时创建跨盘 symlink 会报 `EPERM`（本次将 `TEMP`/`TMP` 指向 `.staging/.tmp/build-temp` 后通过）。这两项是构建环境问题，不是本次适配代码问题；后续重建建议继续使用工作区内临时目录。
- **验证边界**：统一构建入口 `npm run build:desktop` 不构建 Tauri 入口 `dsh-gui.exe`，也不更新 web profile；`src-tauri/ui/app.js` 的 tooltip/注释改动将在下次用户执行 `npm run build` 构建 Tauri 外壳时生效。本次未运行 Tauri 外壳与 Electron 更新/遥测/remote 功能的深度回归；`ds-harness-remote` 账号未配置的网络外部警告与 `dshmarket` 遥测 CORS 错误不属于组合加载失败。`opencode-session` 的 lockfile 仍解析旧 0.4 线类型用于开发期 typecheck，未计为类型检查通过。

## 阶段一结论与待审批

阶段一适配与记录已提交到 `staging/verify`，worktree 工作区干净；主仓库仍在 `master` 的 `c1b92fe`，主工程 harness 子模块仍为 `dsh-v0.4.0-rc.1`，未合并、未在主工程构建或安装。阶段一功能证据齐全（完整 `build:desktop` 退出 0、web dump 退出 0、WebUI 真实渲染/会话/插件页可用、Desktop 落位实例完成欢迎→主界面→插件页交互并已关闭），但存在 **CUA `getApp` 授权超时改用原生截图 + CDP 留证** 的验证限制。等待用户审阅并明确审批后，才可执行阶段二：由用户合并 `staging/verify`、更新主工程子模块指针，并在停止运行中的实例后由用户执行 `npm run build:desktop` 完成实装；本会话不代跑主工程构建或安装。
