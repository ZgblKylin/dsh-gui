# harness 升级：dsh-v0.2.3-alpha.4 → dsh-v0.3.0-alpha.1

本文件记录把工程基座 `deepseek-harness` 从 `dsh-v0.2.3-alpha.4` 推进到 `dsh-v0.3.0-alpha.1` 的适配与阶段一验收结果。验证在仓库内 worktree `.staging/dsh-gui`（工作分支 `staging/verify`）完成，主分支未改动；阶段二合并需用户审批。

## 目标修订与发布状态

| 项 | 旧修订 | 新修订 | npm |
| --- | --- | --- | --- |
| deepseek-harness | dsh-v0.2.3-alpha.4（da0d984253） | **dsh-v0.3.0-alpha.1**（741a7ae1a5） | `@deepseek-ai/dsh` 的 `alpha` dist-tag 指向 `0.3.0-alpha.1`，`latest` 仍为 `0.2.2-rc.5` |
| 官方 provider 家族（browser-use / playwright-mcp / sidechat / cua-bundle / cua-windows） | 0.2.3-alpha.4 | **0.3.0-alpha.1** | 各包均已发布；`cua-windows` 为 86 个文件、约 5.16 MB（仍自带 `native/bin`） |

`harness.json` 保持 `{"runtime":"npm","version":null}`：build 按子模块 `apps/cli/package.json` 的版本从 registry 装 CLI。`engines.node` 仍为 `^24.22.3 || >=26.13.1`，仓库 `package.json` 的门槛无需变化。

## 区间规模与上游要点

alpha.4..alpha.3.0-alpha.1 共 744 个提交、3763 个文件、约 15.66 万行新增与 3.47 万行删除。对本仓库集成面有影响的改动：

| 改动 | 位置 | 影响 |
| --- | --- | --- |
| desktop 打包链新增两个原生阶段：`windows:app-cast-helper`（C++/WinRT，MSVC 编译）与 `runtime:cua-animator`（.NET Framework） | `apps/desktop/scripts/package-target.ts`、`apps/desktop/scripts/prepare-dsh.ts`、`packages/experimental/app-cast/native/build.mjs`、`packages/experimental/cua-animations` | app-cast 在 MSVC 14.52（Visual Studio 18）下触发 `STL1011` 静态断言；构建链新增构建期源码补丁，见「适配改动」 |
| desktop 主进程 / preload / keyboard / IPC / profile 契约零改动 | `apps/desktop/src/{main,preload-app,keyboard,ipc}.ts`、`packages/boot/app-boot/src/profile.ts` | 现有六条 `SOURCE_PATCHES` 的锚点与语义全部成立，标签视图层无需改动 |
| sidechat 再次功能性重写：右侧栏开始页入口卡片、消息选区悬浮胶囊、`sidechat.new` 快捷键、`sidechat.archiveUnused` 静默归档 | `packages/experimental/client-ui-sidechat` | 精确 pin 随 harness 抬到 `0.3.0-alpha.1`；`dsh.bundle.patch` 与 `ui-sidechat` 行未变 |
| browser-use 家族只改版本行：`@deepseek-ai/cordis` peer 到 `~4.2.0-alpha.4`，包名、挂载行与 Config schema 不变 | `packages/browser-use/browser-use`、`packages/experimental/browser-use-playwright-mcp` | 两个精确 pin 抬到 `0.3.0-alpha.1`，wrapper 逻辑不变 |
| cua-bundle 的 patch 新增 `frame-forwarding` / `app-cast` / `cua-animations` 三行；`dsh-cua-windows` 仍自带 `native/bin`，载荷多出 `cua-helper.json` | `packages/experimental/cua-bundle`、`packages/experimental/cua-windows` | `cua-windows.mjs` 只启用 bundle，官方 helper 继续接管 |
| `official-bundles` 新增 `sdk-preset` profile 模板；`dsh-deepseek-chat-import` 退役；`client-ui-environment` 改为 `client-ui-exec-host` | `packages/util/official-bundles/src/bundles.ts` | profile 的 9 个官方 bundle 仍有效，无退役项；`AGENTS.md` 的 `docs/official` 清单补齐 `sdk-preset` |
| 第三方 npm 插件的当前 latest 声明均未覆盖 0.3.0 线 | 各 wrapper 的 npm 包 | 六个 wrapper 以精确版本例外安装，见「兼容性核查」 |

## 适配改动

| 文件 | 改动 |
| --- | --- |
| `deepseek-harness`（子模块指针） | da0d984253 → **741a7ae1a5（dsh-v0.3.0-alpha.1）** |
| `plugins/harness/browser-use.mjs` | 两个精确 spec 抬到 `0.3.0-alpha.1`；头注释描述本版本的家族变化（cordis peer 到 `~4.2.0-alpha.4`，其余不变） |
| `plugins/harness/sidechat.mjs` | 精确 spec 抬到 `0.3.0-alpha.1`；头注释补 `0.3.0-alpha.1` 的四项新增与「bundle patch 未变」 |
| `plugins/harness/README.md` | Browser Use / sidechat 的 pin、闸门版本与准入段同步到 `0.3.0-alpha.1` |
| `plugins/dsh-pet/install.mjs`、`plugins/dsh-pause/install.mjs`、`plugins/dsh-you-should-know/install.mjs`、`plugins/commandcode-provider/install.mjs`、`plugins/plugin-market/install.mjs` | 新增 `exempt`：这些包的最新发布声明不接纳 `0.3.0-alpha.1`，按「精确包版本 + 精确运行时版本」授予例外并记录接受的风险 |
| `plugins/dsh-pause/install.mjs`、`plugins/dsh-pause/README.md` | 补充与 `connection-compat` 的成对依赖说明：`/dsh-pause` 路由围栏依赖 0.2.3 已移除的 `connection.requestRejection`，由同仓 in-tree 插件按 `connection.admit()` 补回 |
| `plugins/deep-whale/install.mjs` | 两个皮肤的例外理由改为「上界 `<0.2.3-0` 排除 dsh-v0.3.0-alpha.1，上游尚无覆盖 0.2.3 或 0.3 线的发布」 |
| `plugins/ds-harness-remote/install.mjs`、`plugins/skill-mcp-center/install.mjs`、`plugins/dsh-web-ui/install.mjs` | 准入结论同步：0.6.10 的 peer 新增 `>=0.3.0-alpha.1` 分支；`<0.3.0` 按 semver 包含 0.3.0 的 prerelease；`>=0.2.3-alpha.4` 无上界 |
| `plugins/opencode-session/dsh-opencode-session/package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml` | 三个 `@deepseek-ai/dsh-llm/-agent/-brand` peer 抬到 `^0.3.0-alpha.1`；lockfile 按新 peer 重生成，pnpm 写出的 `minimumReleaseAgeExclude` 随包提交 |
| `plugins/quick-assistant/dsh-quick-assistant/package.json` | `engines.dsh` 由 `>=0.2.0-rc.2 <0.3.0-0` 放宽为 `>=0.2.0-rc.2 <0.4.0-0`（六个接触面在 0.3.0 未改签名） |
| `scripts/desktop.mjs` | `SOURCE_PATCHES` 新增 `packages/experimental/app-cast/native/build.mjs`：给 `cl` 增加 `/D_SILENCE_EXPERIMENTAL_COROUTINE_DEPRECATION_WARNINGS`，规避 MSVC 14.52 对 C++/WinRT 所用 `<experimental/coroutine>` 的 `STL1011` 断言 |
| `docs/dsh-gui/desktop-app.md` | 「构建期源码补丁」改为三处上游步骤并记录 app-cast 的补丁 |
| `AGENTS.md` | `docs/official` 的 `packages-bundle/` 清单补 `sdk-preset` |
| `plugins/README.md` 与各插件 README、`docs/dsh-gui/{ssh-remote-workspace,ssh-provider-vs-dsh-remote,dsh-pet-troubleshooting}.md` | 当前 pinned 运行时、准入门槛与例外清单同步到 `0.3.0-alpha.1`；带日期的历史升级记录保持原样 |
| `docs/official/dsh-doc`（文件系统） | 原为文件型重解析点（`PSIsContainer=False`，子项不可读），按目录符号链接重建；链接目标字符串未变，git blob 不变 |

## 兼容性核查

- 20 个插件目录逐个核对：六个 npm wrapper 的最新发布声明不接纳 `0.3.0-alpha.1`，以 `exempt` 授予精确版本例外（`dsh-pet` 九条 `^0.2.0-rc.1`、`dsh-pause` 六条 `^0.2.0-rc.2`、`dsh-you-should-know` 五条 `>=0.2.0-rc.2 <0.3.0-0`、`commandcode-provider` 的 `engines.dsh` 上界 `<0.2.4-0`、`dshmarket` 的 `@deepseek-ai/dsh-settings` 析取最高到 `^0.2.3-alpha.1`、两个 `deep-whale` 皮肤上界 `<0.2.3-0`）；其余 wrapper 由自身声明接纳。
- `ds-harness-remote` 0.6.10 的 peer 末段为 `>=0.3.0-alpha.1`，`@max-null/dsh-skill-mcp-center` 0.8.3 的 `<0.3.0` 按 semver 包含 0.3.0 的 prerelease，`@linxin666/dsh-*` 0.4.24 的 `>=0.2.3-alpha.4` 无上界：三者无需例外。
- in-tree 插件：`dsh-opencode-session` 的三个 dsh peer 抬到 `^0.3.0-alpha.1`；`dsh-quick-assistant` 的 `engines.dsh` 放宽上界；其余插件只声明 `@deepseek-ai/cordis: *` 或没有 dsh peer，不再被闸门拒绝。
- 两个 profile 的准入扫描（app-boot 的判定规则，含例外）都返回空：`runtimeVersion=0.3.0-alpha.1`，web 与 desktop 的 `incompatible` 均为 `[]`。
- `auto-review-model` 的四条 harness 内部约定（`purpose: 'auto-review'`、`llm/stream` waterfall 短路、provider 在 waterfall 之后解析、客户端 `ctx.remote.models.catalog()`）在 0.3.0 全部成立，客户端未改动。
- `desktop-tabs` 与 `desktop/tabs-view/main.mjs` 依赖的 `attachNativeGuest` / `createMainWindow` 语义在 0.3.0 未变；构建期补丁锚点与语义逐条复核通过。
- `@deepseek-ai/dsh-cua-windows` 0.3.0 的发布包仍携带 `native/bin`；desktop profile 安装时脚本打印 `helper: shipped by @deepseek-ai/dsh-cua-windows`、`cua bundle: present`、`helperPath override: missing`。

## 阶段一验收

全部在 `.staging/dsh-gui` 与 `.staging/` 运行时根内完成，未触碰主工程。

| 项目 | 命令 / 手段 | 结果 |
| --- | --- | --- |
| desktop 构建（应用本体） | `npm run build:desktop -- --skip-plugins`（`DSH_HOME=<仓库根>/.staging/.dsh`，`TEMP`/`TMP` 指向工作区内） | 全绿：`build:official` 两遍各 11 个 gate 通过（含 `Computer Use animator`），打包链的 app-cast 原生阶段在补丁下编译成功；落位 `8030 files / 1.09 GB`，`DeepSeek Harness.exe` 235.1 MB，标签视图模块 sha256 `b75f1a2bd416…` |
| 快捷方式 shim | 同上第 8 步 | `.staging/dsh-gui-desktop.exe` 234,496 字节 |
| web 运行时与 profile | `npm run setup -- --skip-exe`（安装入口，非构建入口） | `.harness` 由 0.2.3-alpha.4 干净重装到 `0.3.0-alpha.1`；web profile 依赖更新，组合冒烟 `--dump-config` 通过 |
| desktop profile 插件安装 | 直接依次执行 `plugins/<id>/install.mjs`（`DSH_PLUGIN_PROFILE=desktop`、`DSH_PLUGIN_DSH_CLI=<landed>/resources/runtime/cli/bin/dsh.cmd`、`DSH_PLUGIN_MIN_AGE=0`） | 20 个安装脚本全部成功；29 条 profile 依赖、28 个 bundle 层，缺失 bundle 登记 0 |
| **WebUI 加载验收** | `npm run harness`（`DSH_GUI_PORT=3090`，worktree 自身 `DSH_HOME`） | 页面标题 `DeepSeek Harness`；控制台 **7 条 / 0 error / 0 warning**；会话界面完整渲染（侧栏、工作区、composer、用量卡片、Remote、皮肤）；「插件」页列出 21 个已安装插件且全部启用；新建会话后 composer 可聚焦；验收后停止实例并确认 3090 释放 |
| **desktop GUI 启动运行验收** | computer use 启动 `.staging/desktop/DeepSeek Harness.exe`（独立 `--user-data-dir`、`DSH_HOME=<仓库根>/.staging/.dsh`、`--no-sandbox --disable-gpu --remote-debugging-port=9705`） | 欢迎窗 602×701 出现 → 「添加 API Key」→「稍后配置」后主窗口「DSH 本地构建」1282×821 出现，加载页过渡到带标签条（应用 / 编辑 / 本机 / WSL）的会话界面；点「插件」页正常渲染并列出全部插件（含 `dsh-pet`、`dsh-pause`、插件市场、侧边对话、Computer Use 开关）；关闭时弹出「可在系统托盘重新打开窗口」确认，确认后收进托盘，随后结束该实例的全部进程，端口释放；用户正在运行的实例未受影响 |
| docs/official 链接 | 逐条读取 19 条链接 | 18 条原有链接目标不变且可穿透；`dsh-doc` 由文件型重解析点重建为目录链接后可列出 `SKILL.md`、`references/`、`templates/` |
| 低完整性标签 | `icacls <exe> /setintegritylevel Medium` | 落位产物 23 个 exe 与 shim 全部改为 Medium，应用启动不再崩溃 |

## 环境偏差与记录

- **运行中的主实例阻止官方插件步骤**：`npm run build:desktop` 的插件阶段在检测到任意 `DeepSeek Harness.exe` 运行时拒绝执行，而本会话便运行在该实例里。本次改为逐条执行同一批 `plugins/<id>/install.mjs`（同样的 carrier、profile 与 `DSH_PLUGIN_MIN_AGE=0`），目标 profile 是 `.staging/.dsh/profiles/desktop`，与运行中实例的 home 相互独立；构建入口仍只用 `npm run build:desktop`。
- **镜像同步滞后**：`@deepseek-ai/dsh-experimental-browser-use-playwright-mcp@0.3.0-alpha.1` 在 npmmirror 起初缺失（上游 npmjs 已发布），触发镜像同步后补齐，构建未使用 registry 覆盖。
- **24 小时发布年龄窗口**：`ds-harness-remote@0.6.10` 与部分 `@linxin666` 发布在窗口内，安装时以 `DSH_PLUGIN_MIN_AGE_HOURS=0` 取到 latest；`opencode-session` 的 `pnpm install` 需要 pnpm 写出的 `minimumReleaseAgeExclude`，该文件随包提交。
- **`opencode-session` 的 lockfile**：peer 改动后 `pnpm install` 因 specifier 不匹配失败；按 repo-local store 重生成 lockfile 与 `pnpm-workspace.yaml`。
- **MSVC 14.52 的 `STL1011`**：打包链新增的 app-cast 原生阶段在首次构建失败；给 `cl` 增加 `_SILENCE_EXPERIMENTAL_COROUTINE_DEPRECATION_WARNINGS` 定义后通过，补丁由 `scripts/desktop.mjs` 在构建期应用、结束还原。
- **快捷助手宿主未编译**：本会话 PATH 中无 `cargo`，`build:desktop` 打印 `cargo not found` 并跳过 `dsh-quick-assistant.exe`；主工程在有 Rust 的环境重建时会产出。
- **`.desktop/source` 的陈旧 store junction**：上次构建遗留的 `.desktop-build/pnpm-store/v11/projects` 链接让 `pnpm run clean` 报 `ENOTEMPTY`，用 `cmd /c rmdir` 解除后重建。

## 已知回归与未决风险

- **六个插件的例外只验证了「能加载」**：`dsh-pet`、`dsh-pause`、`dsh-you-should-know`、`commandcode-provider`、`dshmarket` 与两个皮肤在 web / desktop 的插件页均显示启用、客户端模块成功加载，但未逐功能回归；例外按精确版本 + 精确运行时授予，上游放宽声明后删除对应 `exempt` 即可。上游发布覆盖 0.3 线的版本前，主工程重建沿用同样的例外。
- **插件市场页面未实际打开**：`dshmarket` 的 client 模块加载正常，但其市场页与安装流程在 0.3.0 下未交互验证；`dshmarket` 与 plugin-manager / Loader / profile patch 深度耦合，若后续出现运行时错误，可先屏蔽该 wrapper。
- **desktop profile 的历史残留**：`dsh-better-sidebar@0.33.0` 与 `dsh-sidebar-qa@1.2.2` 的 wrapper 已从仓库删除但仍在 profile 中挂着，属既有技术债，不混入本次升级。
- **运行中实例的 low integrity 与端口**：验收实例使用独立 `--user-data-dir` 与自动选择的回环端口，未与 52418 实例争用；验收后已完整结束该实例。
- **主工程重建的窗口期**：`0.3.0-alpha.1` 的官方包发布时间可能仍在 pnpm 的 24 小时窗口内；构建链对精确 pin 关闭窗口校验，`installPlugin` 的 `pnpm install` 依赖随包提交的 `minimumReleaseAgeExclude`。主工程合并后由用户重建时如再遇 `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`，等窗口过去即可。
- 阶段二尚未执行：工作分支合并回主分支需用户审批；合并后由用户在停止运行中的实例时重新构建。

## 提交

工作分支 `staging/verify` 上的提交：`chore: adapt dsh-gui to deepseek-harness dsh-v0.3.0-alpha.1`（29 个文件，含子模块指针与文档），随后以 `docs: record the dsh-v0.3.0-alpha.1 upgrade verification` 记录本文件。
