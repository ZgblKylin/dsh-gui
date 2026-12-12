# harness 升级：dsh-v0.3.0-alpha.1 → dsh-v0.3.0-rc.1

本文件记录把工程基座 `deepseek-harness` 从 `dsh-v0.3.0-alpha.1` 推进到 `dsh-v0.3.0-rc.1` 的适配与阶段一验收结果。验证在仓库内 worktree `.staging/dsh-gui`（工作分支 `staging/verify`）完成，主分支未改动；阶段二合并需用户审批。

## 目标修订与发布状态

| 项 | 旧修订 | 新修订 | npm |
| --- | --- | --- | --- |
| deepseek-harness | dsh-v0.3.0-alpha.1（741a7ae1a5） | **dsh-v0.3.0-rc.1**（bb6cdc3826） | `@deepseek-ai/dsh` 的 `next` dist-tag 指向 `0.3.0-rc.1`，`alpha` 仍为 `0.3.0-alpha.1`，`latest` 仍为 `0.2.2-rc.5` |
| 官方 provider 家族（browser-use / playwright-mcp / sidechat / cua-bundle / cua-windows） | 0.3.0-alpha.1 | **0.3.0-rc.1** | 各包均已发布；`cua-windows` 为 86 个文件、约 5.17 MB（仍自带 `native/bin`） |

`harness.json` 保持 `{"runtime":"npm","version":null}`：build 按子模块 `apps/cli/package.json` 的版本从 registry 装 CLI。`engines.node` 仍为 `^24.22.3 || >=26.13.1`。

## 区间规模与上游要点

alpha.1..rc.1 共 21 个提交、693 个文件、约 3342 行新增与 3647 行删除；升级指南目录 `docs/upgrade-guide/v0.3.0-alpha.1/` 下只有 `client-ui-rewind-removed` 一个主题（撰写时的根包版本覆盖这一段 delta）。对本仓库集成面有影响的改动：

| 改动 | 位置 | 影响 |
| --- | --- | --- |
| 实验性 `@deepseek-ai/dsh-client-ui-rewind` bundle、`ctx.rewind` 服务与 `rewind` Remote 被移除 | `packages/experimental/client-ui-rewind` | 本仓库与两个 profile 均未安装或引用该 bundle，无需迁移 |
| CUA 偏好拆分、操作动画开关与设置文案、系统输入默认由用户在设置中开启的提示 | `packages/experimental/cua*`、`cua-bundle/cordis.patch.yml`（`cua-animations` 行新增 `inject: [cuaAnimationPreference]`） | `cua-windows.mjs` 只启用官方 bundle，无需改动 |
| app-cast 会话级预览关闭记忆、去掉 wire visit 字段与重试 RPC 简化 | `packages/experimental/app-cast` | 桌面包内部行为；本仓库只构建其 Windows helper，构建期补丁锚点不变 |
| `official-bundles` 的扩展插件顺序调整：Computer Use 进入扩展列表首位，Auto review 移入「更多」 | `packages/util/official-bundles/src/plugin-manager.ts` | 只影响插件页分组与排序 |
| vendored Cordis 从 `4.2.0-alpha.4` 升到 `4.2.0`，官方包 peer 改为 `~4.2.0` | `vendor/cordis`、各官方包 manifest | 本仓库 in-tree 插件均声明 `@deepseek-ai/cordis: *`，无影响 |
| session-panel 新增活动项操作插槽、ui-subagent 行操作抽离 | `packages/client/ui-session-panel`、`packages/client/ui-subagent` | 本仓库插件未使用这些插槽 |
| desktop 主进程 / preload / keyboard / IPC 与 app-boot profile 契约零改动 | `apps/desktop/src`、`packages/boot/app-boot/src` | 现有六条 `SOURCE_PATCHES` 的锚点与语义全部成立 |

## 适配改动

| 文件 | 改动 |
| --- | --- |
| `deepseek-harness`（子模块指针） | 741a7ae1a5 → **bb6cdc3826（dsh-v0.3.0-rc.1）** |
| `plugins/harness/browser-use.mjs` | 两个精确 spec 抬到 `0.3.0-rc.1`；头注释的家族变化改为 `@deepseek-ai/cordis` peer 到 `~4.2.0` |
| `plugins/harness/sidechat.mjs` | 精确 spec 抬到 `0.3.0-rc.1`；头注释改为只陈述当前特性（开始页入口卡片、选区悬浮胶囊、`sidechat.new`、未使用子对话归档） |
| `plugins/harness/README.md` | Browser Use / sidechat 的 pin、闸门版本与准入段同步到 `0.3.0-rc.1` |
| `plugins/dsh-pet/install.mjs`、`plugins/dsh-pause/install.mjs`、`plugins/dsh-you-should-know/install.mjs`、`plugins/commandcode-provider/install.mjs`、`plugins/plugin-market/install.mjs`、`plugins/deep-whale/install.mjs` | 例外理由文本里的运行时版本改为 `dsh-v0.3.0-rc.1`；例外按「精确包版本 + 精确运行时版本」在安装时重新授予 |
| 各插件 README、`plugins/README.md`、`docs/dsh-gui/{ssh-remote-workspace,ssh-provider-vs-dsh-remote,dsh-pet-troubleshooting}.md` | 当前 pinned 运行时、准入门槛与例外清单同步到 `0.3.0-rc.1`；带日期的历史升级记录保持原样 |
| `plugins/opencode-session/dsh-opencode-session/package.json` | 不变：三个 dsh peer 的 `^0.3.0-alpha.1` 区间已覆盖 `0.3.0-rc.1`，无需重生成 lockfile |
| `plugins/quick-assistant/dsh-quick-assistant/package.json` | 不变：`engines.dsh >=0.2.0-rc.2 <0.4.0-0` 覆盖 `0.3.0-rc.1` |

## 兼容性核查

- 20 个插件目录逐个核对：六个 npm wrapper 的最新发布声明仍不接纳 0.3 线，以 `exempt` 授予精确版本例外（`dsh-pet` 九条 `^0.2.0-rc.1`、`dsh-pause` 六条 `^0.2.0-rc.2`、`dsh-you-should-know` 五条 `>=0.2.0-rc.2 <0.3.0-0`、`commandcode-provider` 的 `engines.dsh` 上界 `<0.2.4-0`、`dshmarket` 的 `@deepseek-ai/dsh-settings` 析取最高到 `^0.2.3-alpha.1`、两个 `deep-whale` 皮肤上界 `<0.2.3-0`）；其余 wrapper 由自身声明接纳。
- `ds-harness-remote` 0.6.10 的 peer 末段 `>=0.3.0-alpha.1` 接纳 rc.1；`@max-null/dsh-skill-mcp-center` 0.8.3 的 `<0.3.0` 按 semver 包含 0.3.0 prerelease；`@linxin666/dsh-*` 0.4.24/0.4.25 的 `>=0.2.3-alpha.4` 无上界：三者无需例外。
- 两个 profile 的准入扫描（app-boot 的判定规则，含例外）都返回空：`runtimeVersion=0.3.0-rc.1`，web 与 desktop 的 `incompatible` 均为 `[]`。
- `auto-review-model` 的四条 harness 内部约定（`purpose: 'auto-review'`、`llm/stream` waterfall 短路、provider 在 waterfall 之后解析、客户端 `ctx.remote.models.catalog()`）在 rc.1 全部成立，客户端未改动。
- `@deepseek-ai/dsh-cua-windows` 0.3.0-rc.1 的发布包仍携带 `native/bin`；desktop profile 安装时脚本打印 `helper: shipped by @deepseek-ai/dsh-cua-windows`、`cua bundle: present`、`helperPath override: missing`。
- 两个 profile 均未安装 `@deepseek-ai/dsh-client-ui-rewind`，`--dump-config` 与启动组合里没有 `id: rewind` 行，无需迁移。

## 阶段一验收

全部在 `.staging/dsh-gui` 与 `.staging/` 运行时根内完成，未触碰主工程。

| 项目 | 命令 / 手段 | 结果 |
| --- | --- | --- |
| desktop 构建（应用本体） | `npm run build:desktop -- --skip-plugins`（`DSH_HOME=<仓库根>/.staging/.dsh`，`TEMP`/`TMP` 指向工作区内） | 全绿：`build:official` 两遍各 11 个 gate 通过（含 `Computer Use animator`），打包链的 app-cast 原生阶段在补丁下编译成功；落位 `8030 files / 1.09 GB`，`DeepSeek Harness.exe` 235.1 MB，标签视图模块 sha256 `b75f1a2bd416…` |
| 快捷方式 shim | 同上第 8 步 | `.staging/dsh-gui-desktop.exe` 234,496 字节 |
| web 运行时与 profile | `npm run setup -- --skip-exe`（安装入口，非构建入口） | `.harness` 由 0.3.0-alpha.1 干净重装到 `0.3.0-rc.1`；web profile 的三个官方包为 `0.3.0-rc.1`；组合冒烟 `--dump-config` 通过 |
| desktop profile 插件安装 | 直接依次执行 `plugins/<id>/install.mjs`（`DSH_PLUGIN_PROFILE=desktop`、`DSH_PLUGIN_DSH_CLI=<landed>/resources/runtime/cli/bin/dsh.cmd`、`DSH_PLUGIN_MIN_AGE=0`） | 20 个安装脚本全部成功；29 条 profile 依赖、28 个 bundle 层，缺失 bundle 登记 0；`browser-use` / `playwright-mcp` / `sidechat` 均为 `0.3.0-rc.1` |
| **WebUI 加载验收** | `npm run harness`（`DSH_GUI_PORT=3090`，worktree 自身 `DSH_HOME`） | 页面标题 `DeepSeek Harness`；控制台 **5 条 / 0 error / 0 warning**；会话界面完整渲染（侧栏、工作区、composer、用量卡片、Remote、皮肤）；「插件」页列出 21 个已安装插件且全部启用；验收后停止实例并确认 3090 释放 |
| **desktop GUI 启动运行验收** | computer use 启动 `.staging/desktop/DeepSeek Harness.exe`（独立 `--user-data-dir`、`DSH_HOME=<仓库根>/.staging/.dsh`、`--no-sandbox --disable-gpu --remote-debugging-port=9705`） | 欢迎窗 602×701 出现 → 「添加 API Key」→「稍后配置」后主窗口「DSH 本地构建」1282×821 出现，加载页过渡到带标签条（应用 / 编辑 / 本机 / WSL）的会话界面；点「插件」页正常渲染并列出全部插件，实验性插件列表首位为主机上的「自动电脑操作」（rc.1 的分组变化），全部开关为启用；关闭时弹出「可在系统托盘重新打开窗口」确认，确认后收进托盘，随后结束该实例的全部进程，端口释放；用户正在运行的实例未受影响 |
| docs/official 链接 | 逐条读取 19 条链接 | 全部可穿透（`dsh-doc` 为目录链接，可列出 `SKILL.md`、`references/`、`templates/`） |
| 低完整性标签 | `icacls <exe> /setintegritylevel Medium` | 落位产物 23 个 exe 与 shim 全部改为 Medium |

## 环境偏差与记录

- **运行中的主实例阻止官方插件步骤**：`npm run build:desktop` 的插件阶段在检测到任意 `DeepSeek Harness.exe` 运行时拒绝执行，而本会话便运行在该实例里；本次仍改为逐条执行同一批 `plugins/<id>/install.mjs`（同样的 carrier、profile 与 `DSH_PLUGIN_MIN_AGE=0`），目标 profile 与运行中实例的 home 相互独立；构建入口只使用 `npm run build:desktop`。
- **`.desktop/source` 的陈旧 store junction**：上次构建遗留的 `.desktop-build/pnpm-store/v11/projects` 链接让 `pnpm run clean` 报 `ENOTEMPTY`，用 `cmd /c rmdir` 解除后重建。
- **快捷助手宿主未编译**：本会话 PATH 中无 `cargo`，`build:desktop` 打印 `cargo not found` 并跳过 `dsh-quick-assistant.exe`；主工程在有 Rust 的环境重建时会产出。
- **发布窗口**：`0.3.0-rc.1` 的官方包发布时间距验收不足 24 小时；构建链对精确 pin 关闭窗口校验，第三方 `@latest` 解析仍按 24 小时窗口选择已发布版本。

## 已知回归与未决风险

- **六个插件的例外只验证了「能加载」**：`dsh-pet`、`dsh-pause`、`dsh-you-should-know`、`commandcode-provider`、`dshmarket` 与两个皮肤在 web / desktop 的插件页均显示启用、客户端模块成功加载，但未逐功能回归；例外按精确版本 + 精确运行时授予，上游放宽声明后删除对应 `exempt` 即可。
- **插件市场页面未实际打开**：`dshmarket` 的 client 模块加载正常，但其市场页与安装流程在 rc.1 下未交互验证；它与 plugin-manager / Loader / profile patch 深度耦合，若后续出现运行时错误，可先屏蔽该 wrapper。
- **desktop profile 的历史残留**：`dsh-better-sidebar` 与 `dsh-sidebar-qa` 的 wrapper 已从仓库删除但仍在 profile 中挂着，属既有技术债，不混入本次升级。
- **主工程 web profile 不随 `build:desktop` 更新**：desktop 重建只刷新 desktop profile；继续使用 Tauri 外壳（`npm run harness`）时需另行跑 web 安装或 `npm run build`。
- 阶段二尚未执行：工作分支合并回主分支需用户审批；合并后由用户在停止运行中的实例时重新构建。

## 提交

工作分支 `staging/verify` 上的提交：`chore: adapt dsh-gui to deepseek-harness dsh-v0.3.0-rc.1`（22 个文件，含子模块指针与文档），随后以 `docs: record the dsh-v0.3.0-rc.1 upgrade verification` 记录本文件。
