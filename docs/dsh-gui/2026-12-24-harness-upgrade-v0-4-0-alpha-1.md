# harness 升级：dsh-v0.3.0-rc.4 → dsh-v0.4.0-alpha.1

本文件记录把工程基座 `deepseek-harness` 从 `dsh-v0.3.0-rc.4` 推进到 `dsh-v0.4.0-alpha.1` 的改动与阶段一验证结果。验证在仓库内 worktree `.staging/dsh-gui`（工作分支 `staging/verify`）完成，主分支与主工程 profile 未改动；阶段二合并需用户明确审批。

## 目标修订与发布状态

| 项 | 旧修订 | 新修订 | npm |
| --- | --- | --- | --- |
| deepseek-harness | dsh-v0.3.0-rc.4（22a53e17f6） | **dsh-v0.4.0-alpha.1**（e018ed8b99，远端默认分支 `master` 最新提交） | `@deepseek-ai/dsh@0.4.0-alpha.1` 已发布；dist-tags `alpha=0.4.0-alpha.1`、`latest=0.3.0-rc.4`、`next=0.3.0-rc.5` |
| 官方 provider 家族（browser-use / playwright-mcp / sidechat） | 0.3.0-rc.4 | **0.4.0-alpha.1** | 三个包均已发布 `0.4.0-alpha.1` |

`harness.json` 保持 `{"runtime":"npm","version":null}`。

## 上游要点与本仓库影响

- 新增 `@deepseek-ai/dsh-auxiliary-model`：Auto review 通过 `auxiliary-model-auto-review` 槽位选择审查模型，默认跟随主模型，可在「插件 → 自动授权审查 → 设置」指定提供方、模型与推理等级；本仓库自研的 `dsh-auto-review-model` 改派插件不再需要，已删除。
- Cordis 关联服务键名改用 `:`：`remote:agentPresets`、`connection:authentication`（`ctx.remote.*` 等属性访问不变；旧 `.` 键名仍有过渡兼容）。
- Cordis 监听器第三参数改为 `EventOptions` 对象；本仓库插件源码未使用布尔简写。
- 工作区存储升到版本 3（`Workspace.path` / `Workspace.status()` 移除）；本仓库插件只读取 `WorkspaceView.path` / `list_workspace` 的 `path` 字段，不受影响。
- `docs/official` 18 条链接全部仍可穿透，且与 `AGENTS.md` 的 `docs/official` 条目一致，无需重建。
- Electron 44 的 asar 层对归档内文件执行 `fs.createReadStream` 时返回 `ENOENT`（`readFileSync` 正常）；上游 `packages/client/modules/src/index.ts` 的 package-asset 路由因此让桌面应用打开插件页时 host 崩溃。作为构建期临时补丁处理，详见下文。

## 适配改动

| 文件 | 改动 |
| --- | --- |
| `deepseek-harness`（子模块指针） | `22a53e17f6` → **`e018ed8b99`（dsh-v0.4.0-alpha.1）** |
| `plugins/harness/auto-review-model.mjs`、`plugins/harness/auto-review-model/` | 删除自研 Auto review 模型覆盖插件源码、客户端卡片、README 与测试 |
| `plugins/harness/auto-review-legacy.mjs`（新增）、`plugins/harness/install.mjs` | 新增旧插件自动清理 installer：删 profile patch 中 `- id: auto-review-model` 覆盖块与旧手工 insert；经 `removeProfileDependencies` 调用 `dsh plugin remove dsh-auto-review-model`，同时清掉依赖、`dsh.profile.bundles` 选择、node_modules 链接与 lockfile；并清掉残留的 `node_modules/dsh-auto-review-model` 与 pnpm `.ignored_dsh-auto-review-model` 目录；幂等 |
| `scripts/plugin-install.mjs` | 新增导出 `removeLegacyOverrideBlocks`：按 id（并核对可选 `name`）删除顶层覆盖块，不动无关 patch；`removeLegacyOverrideBlocks` 保持注释/尾换行 |
| `scripts/plugin-install.test.mjs` | 新增覆盖块解析单测与 `auto-review-legacy` 迁移集成测试（含重复运行幂等、node_modules 残留清理）；29 项通过 |
| `scripts/dsh-gui.mjs`、`scripts/desktop.mjs` | 在兼容性扫描与 wrapper 循环前先执行 `auto-review-legacy.mjs`：旧 `link:` 指向已删除目录时，先跑其他 wrapper 的 pnpm add 会卡在移动/重链 `.ignored` 上 |
| `scripts/desktop.mjs` | `SOURCE_PATCHES` 增加 `packages/client/modules/src/index.ts` 补丁：asset 路由从 `createReadStream(file)` 改为 `Readable.from([readFileSync(file)])` 并移除 `createReadStream` 导入，绕开 Electron 44 asar 流式读取缺陷（只作用于构建 checkout，构建后还原） |
| `plugins/harness/browser-use.mjs`、`plugins/harness/sidechat.mjs` | 官方 npm 包精确 pin 与注释从 `0.3.0-rc.4` 抬到 `0.4.0-alpha.1` |
| `plugins/ai-update/dsh-ai-update/src/client/index.ts` | inject 中 `remote.agentPresets` → `remote:agentPresets` |
| `plugins/connection-compat/dsh-connection-compat/index.js`、README | inject 中 `connection.authentication` → `connection:authentication` |
| `plugins/quick-assistant/dsh-quick-assistant/package.json` | `engines.dsh` 从 `>=0.2.0-rc.2 <0.4.0-0` 放宽到 `<0.5.0-0` |
| `plugins/opencode-session/dsh-opencode-session/package.json`、`pnpm-lock.yaml` | 三条 dsh peer 区间加入 `^0.4.0-alpha.1`，重新生成 lockfile（仍解析到 0.3 版本用于类型/构建） |
| `plugins/commandcode-provider/install.mjs`、`plugins/deep-whale/install.mjs`、`plugins/dsh-pause/install.mjs`、`plugins/dsh-you-should-know/install.mjs` | 豁免文案/注释更新到当前上游区间与 `dsh-v0.4.0-alpha.1`；继续按精确版本接受风险 |
| `plugins/dsh-opencode-go/install.mjs`、`plugins/skill-mcp-center/install.mjs` | 新增 `exempt`：当前最新发布 0.7.6/0.8.4 仍声明 `<0.4.0-0`；按精确版本接受风险 |
| `plugins/plugin-market/install.mjs` | 保留 `exempt`：1.88.10 已声明 `^0.4.0-alpha.1` 但仍在 24h release-age 窗口内，实际安装 1.88.8；豁免覆盖窗口期，待 1.88.10 可安装后可移除 |
| `plugins/dsh-pet/install.mjs` | 0.4.14 的九条 peer 为无上界 `>=0.2.0-rc.1`，已接纳 0.4，移除 `exempt` 与旧说明 |
| `plugins/dsh-web-ui/install.mjs`、`plugins/ds-harness-remote/install.mjs` | 注释同步到当前版本/运行时；无 `exempt` 变更 |
| `plugins/harness/README.md`、`plugins/README.md` | 删除 auto-review-model 说明，改为官方辅助模型审查槽位 + 旧插件自动清理；同步官方包 pin、豁免清单、工具命名与文档 |

## 验证命令与结果

所有命令在 `D:\git\dsh-gui-home\dsh-gui\.staging\dsh-gui` 下执行，显式设置 `DSH_HOME=D:\git\dsh-gui-home\dsh-gui\.staging\.dsh`、`DSH_GUI_RUNTIME_ROOT=D:\git\dsh-gui-home\dsh-gui\.staging`；构建额外设置 `TMP=TEMP=D:\git\dsh-gui-home\dsh-gui\.staging\.tmp-build`，并使用 `DSH_PRIMARY_RUNTIME_PYPI_MIRROR=https://pypi.tuna.tsinghua.edu.cn/` 规避官方 wheel 下载偶发挂起（该镜像只改写下载来源，仍校验 lock 中 SHA-256）。

1. `node --test scripts/plugin-install.test.mjs`：29 pass / 0 fail。
2. `npm run test:scripts`：77 pass / 0 fail。
3. `npm run build:desktop -- --skip-plugins`：退出码 0（因本会话宿主为正在运行的 Desktop，`desktopAppRunning()` 的全局进程守卫必然拒绝插件步骤；沿用 rc.3 验证时的 `--skip-plugins` + 等价重放第 9 步）。产物源 `e018ed8b99`（0.4.0-alpha.1）；`.staging/desktop` 8030 文件 / 1.10 GB；入口 `DeepSeek Harness.exe` 235.1 MB；shim `dsh-gui-desktop.exe` 233,984 B；tabs view `resources/dsh-gui-tabs/main.mjs` 写入。构建日志显示新增 asar 补丁命中并还原 8 个补丁源码文件。quick-assistant overlay host 因本机 PATH 无 `cargo` 未重建（旧 exe 保留），属构建警告，不影响桌面主应用启动。
   - 首次构建因 `.desktop-build/pnpm-store/v11/projects` 遗留两个悬空 junction 报 `ENOTEMPTY`；按 rc.3 升级记录用 `cmd /c rmdir` 清掉 junction 后重试通过。
4. desktop profile 插件重放（等价于构建第 9 步，使用落位应用自带 `resources/runtime/cli/bin/dsh.cmd` 作 carrier、`DSH_PLUGIN_PROFILE=desktop`、`DSH_PLUGIN_MIN_AGE=0`）：21 个 wrapper 全部成功；最终 desktop profile 依赖与 bundle 均不含 `dsh-auto-review-model`，`cordis.patch.yml` 无 `auto-review-model` 覆盖，node_modules 无残留链接或 `.ignored_dsh-auto-review-model`。实测解析安装版本：commandcode-provider 0.21.5、deep-whale 三包 0.3.0-rc.2、ds-harness-remote 0.6.12、dsh-opencode-go 0.7.6、dsh-pause 0.1.11、dsh-pet 0.4.14、dsh-web-ui 三包 0.4.33、dsh-you-should-know 0.1.0、skill-mcp-center 0.8.4、dshmarket 1.88.8、browser-use / playwright-mcp / sidechat 0.4.0-alpha.1。
   - staging desktop profile 中残留的旧 `dsh-better-sidebar@0.32.1`（不在当前 wrapper 集）已用新 CLI 从 staging profile 移除；主 desktop profile 无此依赖。
5. web profile 同步（用落位 CLI 作 carrier 跑同一套 21 个 wrapper）：成功；web profile 的 `dsh-auto-review-model` 依赖、bundle 选择、悬空 node_modules 符号链接与 patch 覆盖全部清除。
6. 组合检查：`<落位 CLI> --profile web --dump-config` 退出码 0，1511 行；无 `duplicate`、`loader entry`、`not found`、`dsh:` 警告或错误。
7. **WebUI 加载验收**：`<落位 CLI> --profile web --port 3095 --no-open` 在空闲端口 3095 启动（日志 `dsh web: http://127.0.0.1:3095/?token=…`）；Playwright 打开带 token URL：
   - 标题 `DSH 本地构建`，版本串 `0.4.0-alpha.1-e018ed8-dirty`；侧栏、工作区、新会话、composer、模型选择、桌宠与插件按钮全部渲染；无错误覆盖层。
   - 点击「新建会话」创建「默认工作区 / 新会话」，关闭「开始使用」引导后 composer 可用；随后点击「插件」页正常列出已安装插件（含 dsh-ai-update、Command Code 提供方、dsh-desktop-tabs、DS Harness Remote、插件市场、dsh-opencode-go、dsh-pause、dsh-pet、dsh-you-should-know、皮肤管理器等）与内置/实验性插件，无 `dsh-auto-review-model`。
   - 渲染进程仅 5 个非插件加载 console error：`dshmarket` 的外部 `https://dsh-market.com/api/telemetry/event` CORS/网络失败 4 条，以及 `ds-harness-remote` 的 `/__remote/lan-status` 404 1 条；另有 1 条 `dsh-pet` 素材取消 warning。无插件/组合加载失败或错误覆盖层。已结束该实例并确认 3095 无监听。
8. **Desktop GUI 启动与运行验收**（computer use / 原生窗口）：
   - `cua.getApp` 对 staging exe 路径两次超时（provider 限制），改用 Windows 原生窗口枚举、Win32 `SetCursorPos`/`mouse_event` 驱动真实窗口与 `PrintWindow` 截图，并用 CDP 读取渲染进程状态作为补充。
   - 启动 `.staging/desktop/DeepSeek Harness.exe`（`DSH_HOME=.staging/.dsh`、`DSH_GUI_ROOT=.staging/dsh-gui`、专用 `--user-data-dir`、`--no-sandbox --disable-gpu --remote-debugging-port=9334`）：首次启动出现欢迎窗口（924×1064 物理像素，`DeepSeek Harness`）；原生点击「添加 API Key」→ 出现 API Key 引导页 → 点击「稍后配置」→ 欢迎窗口关闭，主窗口 `DSH 本地构建`（1942×1243）出现，标题栏标签（应用/编辑/本机/+）、侧栏、默认工作区/新会话、桌宠、composer、模型选择就绪。
   - **修复前**点击「插件」页导致 host 崩溃（`ENOENT ...plugin-manager-empty-dark-e11887df4d60.svg not found in app.asar`）；复现证实 Electron 44 的 asar `fs.createReadStream` 对所有归档文件报 ENOENT，而 `readFileSync` 正常。加入 `SOURCE_PATCHES` 补丁并重新构建后，再次完成欢迎 → API Key →「稍后配置」→ 主窗口流程，并原生点击左侧「插件」：插件页正常渲染（已安装列表、内置、实验性、空态插图均可见），无崩溃、无错误覆盖层；CDP 检查 `consoleErrors=[]`、`overlays=[]`、`hasComposer=true`；stderr 无错误；仅 4 条未管理的旧 `dsh-sidebar-qa` 关于无右侧栏的 warning。已结束 staged Desktop 实例（无残留进程，后端端口 56132 无监听）。
9. `docs/official` 逐条检查：18 条链接全部可穿透，`AGENTS.md` 目录条目与 `docs/official/` 逐项一致。

## 屏蔽项与未决风险

- **未自动清理的历史第三方插件**：主工程 profile（未改动）里存在不在 `plugins/` wrapper 集内的历史插件：web profile 的 `dsh-better-sidebar@0.33.0`、`@linxin666/dsh-client-ui-model-capabilities@0.4.6`、`dsh-sidebar-qa@1.2.2`；desktop profile 的 `dsh-bundle-antigravity-acp@2.2.0`、`dsh-tps-ttft@1.0.1`。其中 `dsh-better-sidebar`、`dsh-bundle-antigravity-acp`、`dsh-tps-ttft` 的声明范围不接纳 0.4.0-alpha.1，启动时会被准入闸门跳过并打印 warning；本次只移除了 staging desktop profile 中的旧 `dsh-better-sidebar` 以完成验收，未处置主工程 profile 里的其它未管理插件。建议用户在实装后核对并卸载不再需要的旧插件（或由后续任务单独清理）。`dsh-sidebar-qa@1.2.2` 可加载但提示无右侧栏，仅保留选区弹层与「添加到对话」。
- **旧 `dsh-auto-review-model` 自动清理**：阶段二合并后，主 desktop profile 中残留的旧插件依赖/bundle/patch/链接会在用户停止 Desktop 并执行 `npm run build:desktop`（或 `npm run build` / `npm run install:plugins`）时由 `auto-review-legacy.mjs` 自动清除；主 web profile 同理由 `npm run build` 清理。若个别旧 profile 使用 flow 风格 `- { id: auto-review-model, ... }` 覆盖块（当前插件卡片写入的是块状 YAML），不在文本清理范围内，但删除依赖/bundle 后不会影响加载。
- **精确版本风险豁免**：`dsh-opencode-go@0.7.6`、`@max-null/dsh-skill-mcp-center@0.8.4`、`commandcode-provider@0.21.5`、`deep-whale` 两套皮肤 `0.3.0-rc.2`、`dsh-pause@0.1.11`、`dsh-you-should-know@0.1.0`、`dshmarket@1.88.8` 在 staging WebUI 与 desktop GUI 中已加载且无加载报错，但它们声明的上游范围尚未覆盖 `0.4.0-alpha.1`，按精确版本+运行时豁免接受风险；深度功能未逐项回归。`dshmarket` 待 1.88.10 通过 24h 窗口后应移除豁免。`dsh-you-should-know` 历史已知的设置页模型目录调用降级（`ctx.remote.session.modelCatalog()`）仍在。
- **quick-assistant overlay host**：本机 PATH 无 `cargo`，本次构建只保留已有 exe 并给出警告；快捷助手设置页可能报告缺少 helper。有 Rust 工具链时重新执行构建会补齐。
- **构建偏差**：因正在运行的 Desktop 是本次会话宿主，`npm run build:desktop -- --skip-plugins` 后以等价脚本重放插件步骤；完整的不带旗标构建需在停止主 Desktop 后由用户执行（本会话不平扰宿主实例）。`desktop.mjs` 对 Electron 44 asar 流式读取的源补丁在构建 checkout 临时应用并还原；若上游修复该问题或锚点移动需同步复核。
- **主工程 `.harness` 仍为旧版本**：阶段一未在原仓库执行任何构建/安装；主工程 `npm run build:desktop` 会重新构建并安装 desktop 产物，`harness.json` 的 `runtime: npm` 会在后续 `npm run build` 时从 registry 安装 `@deepseek-ai/dsh@0.4.0-alpha.1`（已核实该版本与 alpha dist-tag 可解析）。

## 阶段一结论与待审批

阶段一适配改动与本记录在同一提交中提交到 `staging/verify`。全部验证在 worktree 内完成，工作区无未提交改动；阶段二合并回主分支与主工程子模块更新尚未执行，需用户明确审批后按 `dsh-gui-update` skill 完成。
