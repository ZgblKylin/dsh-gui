# harness 升级：dsh-v0.2.3-alpha.3 → dsh-v0.2.3-alpha.4

本文件记录把工程基座 `deepseek-harness` 从 `dsh-v0.2.3-alpha.3` 推进到 `dsh-v0.2.3-alpha.4` 的适配与阶段一验收结果。验证在仓库内 worktree `.staging/dsh-gui`（工作分支 `staging/verify`）完成，主分支未改动；阶段二合并需用户审批。

## 目标修订与发布状态

| 项 | 旧修订 | 新修订 | npm |
| --- | --- | --- | --- |
| deepseek-harness | dsh-v0.2.3-alpha.3（841f76d3c5） | **dsh-v0.2.3-alpha.4**（da0d984253） | `@deepseek-ai/dsh` 的 `latest` 仍为 `0.2.2-rc.5`，`0.2.3-alpha.4` 只在 `alpha` dist-tag 上 |
| 官方 provider 家族（browser-use / playwright-mcp / sidechat / cua-bundle / cua-windows） | 0.2.3-alpha.3 | **0.2.3-alpha.4** | 各包均已发布 `0.2.3-alpha.4`；`cua-windows` 从 38 个文件 170 KB 变为 78 个文件 5 MB（tarball 内开始带 `native/bin/win-x64`） |

`harness.json` 保持 `{"runtime":"npm","version":null}`：build 按子模块 `apps/cli/package.json` 的版本从 registry 装 CLI。`engines.node` 仍为 `^24.22.3 || >=26.13.1`，本仓库 `package.json` 的门槛无需变化。

## 区间规模与上游要点

alpha.3..alpha.4 共 737 个提交、4005 个文件、约 14.1 万行新增与 3.1 万行删除；包集合从 420 个增到 436 个，**没有包被删除**。升级指南 24 份全部挂在 `docs/upgrade-guide/v0.2.3-alpha.3/` 下（目录名是撰写时的根包版本，覆盖的正是 alpha.3 → alpha.4 的 delta，`v0.2.3-alpha.4/` 尚不存在）。

| 改动 | 位置 | 影响 |
| --- | --- | --- |
| 模型目录 Remote 迁移：`remote.session.modelCatalog()` / `initializeDefaultModel()` → `remote.models.*`，目录类型 `ModelProviderGroup` / `ModelCatalog` 改由 `@deepseek-ai/dsh-api-settings-controller/types` 导出，错误码改 `models/provider-*` | `packages/api/settings-controller`、`packages/api/session-controller`、指南 `v0.2.3-alpha.3/models-remote` | 本仓库唯一被打破的代码：`auto-review-model` 的客户端卡片 |
| `@deepseek-ai/dsh-session` 由插件降为库，`ctx.sessions` 改由新包 `@deepseek-ai/dsh-session-store` 提供；新增 `dsh-session-data` / `dsh-session-data-persisted`，旧会话构造 API 删除 | `packages/core/session*`、指南 `session-store-package` / `session-data-package` / `session-construction-data` | 本仓库没有直接的 `Session.create` / `ctx.sessions.fork` 调用；`session-log-relay` 的 `ctx.sessions.get()` 仍可用 |
| `conversation.session.panel.indicator` 插槽删除，改为 `sessionActivities.registerSource()` + keyed 插槽 `conversation.session.panel.activity.icon` | `packages/client/ui-session-panel` | 本仓库没有注册该插槽；sidechat 用的是 `.section` / `.details` / `.fold`，不受影响 |
| Web 外壳不再打包 React：新增 `client-ui-react` 包与 `web-app` 的 `ui-react` 行（`immediately: true`）提供 `react` 等模块 id | `packages/client/web`、`packages/bundle/web-app` | in-tree 客户端插件把 React 留在 external，随官方 web-app bundle 加载即可 |
| CUA 系统输入默认关闭（macOS 与 Windows 都一样），需 `ui-cua` 行 `blockSystemInput: false` 或插件页开关；授权记录省略 `persistable` | `packages/experimental/cua*`、指南 `cua-system-input-default` / `cua-application-authorization` | `cua-windows.mjs` 只启用官方 bundle；系统输入由用户在插件页自行开启 |
| Windows CUA helper 官方化：`@deepseek-ai/dsh-cua-windows` 的 npm 包与 desktop 产物都携带 `native/bin/win-x64/dsh-cua-windows.exe`，provider 在无 `helperPath` 覆盖时按自身包根解析；native 工程从 .NET 10 改为 .NET Framework | `packages/experimental/cua-windows`、`apps/desktop/packaging` | `cua-windows.mjs` 的本地编译段退役 |
| sidechat 功能性重写：Host 半新增 `sidechat.fork` Remote 与 `sideConversations` 投影、向来源会话追加 `plugin:client-ui-sidechat/forked`；客户端新增 session-panel / session-status / api-remotes 注入，Host 新增 4 条精确 peer | `packages/experimental/client-ui-sidechat` | 精确 pin 随 harness 同批抬到 `0.2.3-alpha.4`；bundle patch 未变 |
| vendored cordis 抬到 `4.2.0-alpha.3`，因此官方包 peer 写 `@deepseek-ai/cordis ~4.2.0-alpha.3` | `vendor/cordis` | provider 家族与 sidechat 的 peer 随之移动 |
| pi-ai 1.8.0：模型目录移除 310 个模型 id、39 个容量下调，`openai-completions` 非 `api.openai.com` 改发 `system` 角色 | `packages/llm/llm-pi-ai`、指南 `pi-ai-model-catalog` / `pi-ai-request-defaults` | 影响用户路由，不影响插件契约 |
| `ctx.emit()` 改为跑完全部监听器、同步错误合并为 `AggregateError`；同一次 dispatch 中已被移除的监听器被跳过 | `vendor/cordis`、指南 `cordis-emit-error-isolation` / `cordis-listener-removal-snapshot` | 本仓库插件不依赖「首个监听器抛错即停」或「移除后仍被调用」 |
| `session-log-deepseek` 的上传按出站主机名门控（默认只发 `deepseek.com` 子域，其它需 `DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS`） | `packages/session/session-log-deepseek` | `session-log-relay` 契约不变；自定义 baseURL 会静默停传，见风险段落 |
| 新增持久化格式：`session-auto-resume-source`、`workspace-root-change.environment`（均向后兼容） | `docs/persistence-changes/` | 旧日志仍可读，无需迁移 |

## 适配改动

| 文件 | 改动 |
| --- | --- |
| `deepseek-harness`（子模块指针） | 841f76d3c5 → **da0d984253（dsh-v0.2.3-alpha.4）** |
| `plugins/harness/browser-use.mjs` | 两个精确 spec 抬到 `0.2.3-alpha.4`；头注释改为描述本版本的家族变化（cordis peer 跟到 `~4.2.0-alpha.3`） |
| `plugins/harness/sidechat.mjs` | 精确 spec 抬到 `0.2.3-alpha.4`；头注释同步 |
| `plugins/harness/auto-review-model/src/client/card-controller.ts` | 目录改走 `ctx.remote.models.catalog()`；`ModelProviderGroup` 改从 `@deepseek-ai/dsh-api-settings-controller/types` 导入 |
| `plugins/harness/auto-review-model/src/client/index.tsx` | fiber inject 的 `remote.session` 换成 `remote.models`（与官方 `ui-settings-subagent` 对齐） |
| `plugins/harness/auto-review-model/src/client/card-controller.test.mjs` | 假的 remote 从 `session.modelCatalog` 改为 `models.catalog`；7 个客户端用例仍全通过 |
| `plugins/harness/auto-review-model/README.md`、`plugins/harness/README.md` | 升级检查清单第 5 条改写为 `remote.models.catalog`，并补一条「目录 Remote」复核项 |
| `plugins/harness/cua-windows.mjs` | 删除 .NET 编译段、`helperPath` 写入与运行期检查点；脚本改为只启用 `@deepseek-ai/dsh-cua-bundle`，并移除它早先写在 `cua-windows` 行的 `helperPath` 覆盖（只删等于 `<DSH_HOME>/cua/win-<arch>/dsh-cua-windows.exe` 的值，覆盖是唯一键时整行删除） |
| `plugins/README.md`、`plugins/harness/README.md` | CUA 段改为「官方产物自带 helper、脚本只启用开关并退役旧覆盖」；sidechat 段补 Host 半的新 Remote 与来源会话面板；harness wrapper 的安装器清单补 `cua-windows.mjs` / `sidechat.mjs`；`dsh-you-should-know` 补已知降级 |
| `plugins/README.md`（commandcode 段） | 补正为一个已达成的事实：自 `0.19.0` 起 `engines.dsh` 第二段接纳 0.2.3 线，wrapper 已不传 `exempt`（原文仍描述旧的豁免） |
| 19 个文件（`plugins/README.md`、`plugins/harness/README.md`、各 npm wrapper 的 `install.mjs` 与 `README.md`、`docs/dsh-gui/{ssh-remote-workspace,ssh-provider-vs-dsh-remote,dsh-pet-troubleshooting}.md`、`plugins/deep-whale/install.mjs` 的例外说明） | 当前 pinned 运行时与官方精确版本的版本串由 `0.2.3-alpha.3` 同步到 `0.2.3-alpha.4`；带日期的历史升级记录保持原样 |

`docs/official` 的 19 条链接在新修订下全部可穿透（10 条目录链接能列出子项、9 条文件链接能读到内容），无需改指或删除。

## 兼容性核查

- 20 个插件目录逐个核对：14 个 npm wrapper 的声明在 `includePrerelease` 语义下都接纳 `0.2.3-alpha.4`；`presets/` 当前没有实例，安装阶段为空。
- 官方 provider 家族与 sidechat 在 registry 有 `0.2.3-alpha.4`，peer 精确指向运行时版本，准入闸门接纳；browser-use 家族的包内代码在本区间只有版本行变化，sidechat 是功能性重写但 bundle patch 未变。
- 两个 deep-whale 皮肤仍按精确版本例外安装（peer 上界 `<0.2.3-0` 不接纳 0.2.3 线，上游尚无覆盖该线的发布）；例外按「精确包版本 + 精确运行时版本」生效，重装时自动按 alpha.4 重新授予（profile 的 `compatibility.json` 已记录）。
- `auto-review-model` 的 Host 半依赖（`purpose: 'auto-review'` 标记、`llm/stream` waterfall 短路、provider 在 waterfall 之后解析、上游仍无 reviewer 模型配置）四条在 alpha.4 全部成立；只有客户端目录 Remote 需要改，已改。
- 其余 in-tree 插件（ai-update、auto-update、commandcode-provider、connection-compat、desktop-tabs、mcp-on-demand、opencode-session、quick-assistant、remote、remote-tab-boot、session-log-relay）用到的服务、插槽、事件与 CLI 入口在 alpha.4 未变；`connection.requestRejection` 仍不存在，`connection-compat` 必须保留。
- `dsh-you-should-know@0.1.0`（上游唯一版本）的浏览器半仍调用已移除的 `ctx.remote.session.modelCatalog()`，属上游未适配：设置页「观察模型」目录加载失败、下拉为空，提醒、解释、标记与主会话接力不受影响。已在 `plugins/README.md` 与插件 README 记录。

## 阶段一验收

全部在 `.staging/dsh-gui` 与 `.staging/` 运行时根内完成，未触碰主工程。

| 项目 | 命令 / 手段 | 结果 |
| --- | --- | --- |
| desktop 构建（应用本体） | `npm run build:desktop -- --skip-plugins`（`DSH_HOME=.staging/.dsh`，`TEMP`/`TMP` 指到工作区内） | `build:official` 10/10 gate 通过（official 与 local 两遍）、打包链完成（electron-builder 26.17.0）、落位 `7996 files / 1.08 GB`；`DeepSeek Harness.exe` 235.1 MB |
| 快捷方式 shim | 同上第 8 步 | `.staging/dsh-gui-desktop.exe` 234,496 字节 |
| 快捷助手原生宿主 | 同上第 8 步 | 未产出（`cargo not found`，见环境偏差）；插件按设计降级 |
| desktop profile 插件安装 | `npm run build:desktop -- --plugins-only`（主人关闭实例后执行一次，本会话随后复跑复核） | 20 个安装脚本、29 条 profile 依赖、28 个 bundle 层，`bundles reconciled: 0`（`every dsh.bundle.patch dependency is registered`）；`browser-use` / `playwright-mcp` / `sidechat` 均为 `0.2.3-alpha.4`；`cua-windows` 打印 `helper: shipped by ...`、`cua bundle: present`、`helperPath override: missing`（旧覆盖已退役） |
| 组合配置 | worktree 落位应用的 CLI（`0.2.3-alpha.4`）对 web profile `--dump-config` | 渲染正常，无 `duplicate loader entry id`、无缺失插件；desktop profile 的 dump 按设计被拒绝（由 Electron 应用独占） |
| **desktop 应用验收（WebUI + GUI）** | `DeepSeek Harness.exe --user-data-dir=<LOCALAPPDATA>\dsh-staging-probe-0245 --no-sandbox --disable-gpu --remote-debugging-port=9704`，`DSH_HOME=.staging/.dsh` | 见下 |
| docs/official 链接 | 逐条读取 19 条链接 | 10 个目录可列出子项、9 个文件可读到内容 |

desktop 应用验收的证据：

- computer use：`cua` 枚举到该实例的欢迎窗（1 个窗口，602×701，`isOnScreen: true`）并截取窗口图；随后在欢迎页点「添加 API Key」→「稍后配置」离开引导，欢迎窗关闭、主窗口出现（`MainWindowTitle = DSH 本地构建`，`MainWindowHandle = 200820`）。
- 渲染进程：CDP 重载后 **console 17 条 / 0 error / 0 exception / 0 条 error 级 log**；6 条 warning 是既有的 4 条 `dsh-sidebar-qa` 右侧栏提示与 2 条 `[connection] generation is still not ready after 3000ms`。
- 界面：页面显示品牌版本 `0.2.3-alpha.4-da0d984-dirty`，左侧导航含 新会话 / 插件 / 插件市场 / 自动化任务 / 技能中心 / 工作区 / Remote，composer 与模型选择就绪，maid-atelier 皮肤渲染正常。
- 交互：点击「插件」进入插件页，页面列出内置插件配置、实验性插件（含「自动电脑操作」）与已安装插件（`dsh-ai-update`、`dsh-auto-review-model`、`dsh-auto-update`、Better Sidebar、Command Code 提供方、`dsh-desktop-tabs`、`ds-harness-remote`、`dsh-mcp-on-demand`、`dsh-opencode-session`、`dsh-pause`、`dsh-pet`、`dsh-remote`、`dsh-remote-tab-boot`、`dsh-sidebar-qa` 等）。
- Computer Use 走官方 helper：实例运行期间可见 `dsh-cua-windows.exe` 子进程，路径来自应用的 `resources/app.asar.unpacked/.../dsh-cua-windows/native/bin/win-x64`。
- 验收后关闭实例（进程与 9704 端口均已释放）。

### 环境偏差与记录

- **主实例占用进程名**：`build:desktop` 的插件步骤在任何 `DeepSeek Harness.exe` 运行时拒绝执行。本次由主人完全退出实例后以官方 `--plugins-only` 执行，随后切到 Tauri 外壳继续本会话；本会话复跑同一条命令复核。
- **`ELECTRON_RUN_AS_NODE` 会破坏直接启动**：从 DSH 会话里 `Start-Process` 启动 desktop 应用会继承 `ELECTRON_RUN_AS_NODE=1`（应用用它把自己当作 node 运行 host），此时 Electron 把 GUI 参数当作 node 选项并报 `bad option: --user-data-dir=...`（退出码 9）。启动前必须清掉该变量与 `DSH_INSTALL_DIR` / `DSH_NODE_EXECUTABLE` / `DSH_PROFILE*` / `DSH_SESSION_ID` / `DSH_SHELL` / `DSH_WEB_URL`。
- **构建的临时目录必须在工作区内**：`prepare:dsh` 用 pnpm 把临时工程目录注册进 store，跨盘（`C:\...\Temp` → `E:`）时走 `symlink` 并在本机报 `EPERM`。把 `TEMP`/`TMP` 指到 `.staging/.tmp/build-temp` 后通过；本机不授予创建符号链接的权限。
- **中断构建遗留的 store junction**：`.desktop-build/pnpm-store/v11/projects` 下指向已删临时目录的 junction 会让 `pnpm run clean` 报 `ENOTEMPTY`，用 `cmd /c rmdir` 逐个解除后重建即可。
- **electron-builder 缓存被当成 ESM**：`.staging/.cache/electron-builder/package.json` 必须写 `{"type":"commonjs"}`（嵌套布局把运行时根放进了仓库，Node 会向上找到仓库的 `"type":"module"`）。
- **低完整性标签**：`.staging/` 位于工作区内，新构建的 exe 带 Low 标签，应用启动即崩溃。按 `windows-acl-low-integrity-label.md` 对入口 exe、primary-runtime 的 node/python、shim 与 `dsh-cua-windows.exe` 执行 `icacls /setintegritylevel Medium` 后正常。
- **渲染进程需要 `--disable-gpu`**：与上次升级一致，不带该开关时渲染进程在启动阶段崩溃。
- **快捷助手宿主缺失**：本会话 shell 里 `cargo` 不在 PATH，`build:desktop` 对 quick-assistant 打印 `cargo not found` 并跳过；主工程重建（cargo 在 PATH 的终端）会产出该 exe。
- **`cua` 在主窗口打开后枚举超时**：欢迎窗阶段 `getWindows` / 截图正常；主窗口打开后同一实例的 `cua.getApp` / `getWindows` 反复超时（120s、240s、300s 各一次），因此主窗口的观测改用 CDP 截图、DOM 文本与 Win32 窗口句柄，交互通过页面内真实控件点击验证。
- **24 小时发布年龄窗口**：`0.2.3-alpha.4` 的官方包发布时间距验收不足 24 小时，desktop profile 的 pnpm 供应链策略本会拒绝；该 profile 的 `pnpm-workspace.yaml` 已有 `minimumReleaseAge: 0`，`build:desktop` 的插件步骤也注入 `DSH_PLUGIN_MIN_AGE=0`，本次安装未受阻。主工程同一窗口内重建若报 `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`，等窗口过去或对该 profile 做同样设置。

### Computer Use 的原生 helper 来源

Computer Use 在原修订里由本仓库的 `cua-windows.mjs` 用 .NET 10 SDK 从子模块源码编译 helper，产物落在 `<DSH_HOME>/cua/win-<arch>` 并把 `cua-windows` 行的 `config.helperPath` 指过去。目标修订把该二进制并入了发布产物，本仓库因此不再编译：

| 来源 | 位置 | 证据 |
| --- | --- | --- |
| npm 包 | `@deepseek-ai/dsh-cua-windows@0.2.3-alpha.4` 的 `native/bin/win-x64/` | `npm pack` 得到 78 个文件、约 5 MB（alpha.3 是 38 个、170 KB），其中 `dsh-cua-windows.exe` 654,848 字节 |
| desktop 产物 | `resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64/dsh-cua-windows.exe` | 打包日志把该 exe 列入待签名清单；落位后实测 654,848 字节，与 npm 包一致 |
| 运行时解析 | provider 的 `prepareNativeExecutable` | 没有 `helperPath` 覆盖时按自身包根解析，`nativeExecutablePath` 把 `app.asar` 改写为 `app.asar.unpacked` |
| 实际进程 | 验收实例的子进程 | `dsh-cua-windows.exe` 的路径是 `.staging/desktop/resources/app.asar.unpacked/.../native/bin/win-x64/dsh-cua-windows.exe`，不是本仓库旧的构建产物 |

`plugins/harness/cua-windows.mjs` 因此只做两件事：把 `@deepseek-ai/dsh-cua-bundle` 写进 `dsh.profile.bundles`，以及删除本仓库早先写入的 `helperPath` 覆盖（旧 helper 与当前运行时的启动参数不兼容）。主工程的两个 profile 在合并后重建时会被同一条逻辑清理：`E:\Git\dsh-gui-home\.dsh\profiles\web\cordis.patch.yml` 第 317 行与 `…\desktop\cordis.patch.yml` 第 12 行当前仍指向 `E:\Git\dsh-gui-home\.dsh\cua\win-x64\dsh-cua-windows.exe`（162,816 字节的旧构建），该目录下的旧二进制在覆盖退役后可以删除。

## rebase 复验（desktop-tabs 合并之后）

主仓库随后把 `desktop-tabs` 的 WebContentsView 提交合入 `master`（`00e2e39` → `c3aaab5`，10 个提交、22 个文件）。本节记录把本工作分支重放到新基线之后的复验。

- **重放**：`npm run staging -- sync --rebase`，两个提交无冲突地落到 `c3aaab5` 上（`57438ff`、`9d4fd11`）。两侧改动的文件集合没有交集（合并侧是 `plugins/desktop-tabs/**`、`desktop/tabs-view/**`、`scripts/desktop.mjs` 与一份文档）。
- **构建**：合并带入的 `scripts/desktop.mjs` 新增三条 `SOURCE_PATCHES`（`apps/desktop/src/preload-app.ts`、`keyboard.ts`、`main.ts`），它们的锚点写在旧修订上。重建时六条补丁全部命中（`patched for the build: …`），构建仍全绿，说明锚点在 alpha.4 的源码里仍唯一匹配。
- **插件**：重跑 `npm run build:desktop -- --plugins-only`，20 个脚本、bundles 已全部登记；`desktop-tabs` 以新源码重建（`lib/index.js` 215.72 kB、`lib/client.js` 192.55 kB）；`cua-windows` 打印 `helperPath override: missing`。
- **验收**：新实例（`--user-data-dir=…\dsh-staging-probe-0246`）欢迎窗 → 主窗口，渲染进程 console **12 条 / 0 error / 0 exception**，警告仍是既有的 4 条 `dsh-sidebar-qa` 与 2 条 `connection` 慢；页面版本 `0.2.3-alpha.4-da0d984-dirty`；`window.dshDesktop.tabViews` 暴露 `create / setBounds / show / hide / destroy / focus / execute / onTitle / onNotify / onContextMenu`，即合并进来的标签视图层已随应用生效；点「插件」页正常渲染并列出已安装插件；Computer Use 子进程来自官方打包产物。验收后实例与 9704 端口均已释放。

## 已知回归与未决风险

- **`dsh-you-should-know@0.1.0` 的设置页降级**：上游唯一版本仍调用 `ctx.remote.session.modelCatalog()`，alpha.4 已移除该方法，因此「观察模型」目录加载失败、下拉为空；插件核心功能不受影响。上游发版后重跑 wrapper 即修复。
- **两个 skin 的精确版本例外**：`<0.2.3-0` 上界仍排除整条 0.2.3 线，例外按「精确包版本 + 精确运行时版本」生效，下一次 harness 升级会自动失效。
- **社区 wrapper 的 `@latest` 已随本次安装前移**：`commandcode-provider` 0.19.0 → 0.19.6、`ds-harness-remote` 0.6.8 → 0.6.9、`dsh-pet` 0.4.9 → 0.4.12、`dshmarket` 1.85.0 → 1.86.1。它们是各自上游的最新发布，主工程重建时会装入同样的版本。
- **profile 里的历史残留**：`dsh-better-sidebar@0.33.0` 与 `dsh-sidebar-qa@1.2.2` 的 wrapper 已从仓库删除，但 desktop profile 仍装并在 `dsh.profile.bundles` 里挂着；`dsh-sidebar-qa` 的右侧栏提示就是本次 4 条 warning 的来源。清理属独立的卸载任务，不混入本次升级。
- **`session-log-relay` 的端点假设**：`dsh_session_log` 现在只发往 `deepseek.com` 子域或 `DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS` 列出的主机；默认 `provider: deepseek-account` 命中，自定义 DeepSeek 兼容 baseURL 会静默停传。
- **`agent/pre-step` 已标记 deprecated**（alpha.3 起就如此）：`session-log-relay` 与 `dsh-pause` 仍依赖它，属既有技术债。
- **worktree 里残留的 10 个未合并提交**：`desktop-tabs` 的 WebContentsView 实验提交（原 `staging/verify` 顶端 `c3aaab5`）已备份到分支 `staging/verify-backup-2026-12-06`，本次验证基线取主仓库 HEAD。
- 阶段二尚未执行：工作分支合并回主分支需用户审批；合并后由用户在停止运行中的实例时重新构建。

## 提交

工作分支 `staging/verify` 上的提交（重放到 `c3aaab5` 之后）：`57438ff chore: adapt dsh-gui to deepseek-harness dsh-v0.2.3-alpha.4`（26 文件）与 `9d4fd11 docs: record the dsh-v0.2.3-alpha.4 upgrade verification`（升级记录、rebase 复验与 helper 来源核查）。
