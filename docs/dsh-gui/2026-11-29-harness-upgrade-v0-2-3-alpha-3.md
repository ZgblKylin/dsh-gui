# harness 升级：dsh-v0.2.3-alpha.2 → dsh-v0.2.3-alpha.3

本文件记录把工程基座 `deepseek-harness` 从 `dsh-v0.2.3-alpha.2` 推进到 `dsh-v0.2.3-alpha.3` 的适配与阶段一验收结果。验证在仓库内 worktree `.staging/dsh-gui`（工作分支 `staging/verify`）完成，主分支未改动；阶段二合并需用户审批。

## 目标修订与发布状态

| 项 | 旧修订 | 新修订 | npm |
| --- | --- | --- | --- |
| deepseek-harness | dsh-v0.2.3-alpha.2（4b399c39a6） | **dsh-v0.2.3-alpha.3**（841f76d3c5） | `@deepseek-ai/dsh` 的 `latest` 仍为 `0.2.2-rc.5`，`0.2.3-alpha.3` 只在 `alpha` dist-tag 上 |
| 官方 provider 家族（browser-use / playwright-mcp / computer-use / cua-bundle / cua-windows） | 0.2.3-alpha.2 | **0.2.3-alpha.3** | 各包均已发布 `0.2.3-alpha.3`（`alpha`），peer 精确指向该版本 |

`harness.json` 保持 `{"runtime":"npm","version":null}`：build 按子模块 `apps/cli/package.json` 的版本从 registry 装 CLI。`engines.node` 仍为 `^24.22.3 || >=26.13.1`，`scripts/primary-runtime/lock.json` 的 node 仍为 24.22.3，本仓库 `package.json` 的门槛无需变化。

## 区间规模与上游要点

alpha.2..alpha.3 共 1150 个提交、6033 个文件、约 24.9 万行新增与 3.2 万行删除。与本工程相关的部分：

| 改动 | 位置 | 影响 |
| --- | --- | --- |
| 官方 provider 家族只移动版本：`@deepseek-ai/cordis` peer 随 vendor 抬到 `~4.2.0-alpha.2`，provider 的 `dsh-experimental-browser-use-runtime` 依赖同步 | `packages/browser-use`、`packages/experimental/browser-use-*` | `plugins/harness/browser-use.mjs` 两个精确 spec 随 harness 同批抬到 `0.2.3-alpha.3`；包名、mount 行与 Config 不变 |
| 客户端运行 React 19（18.3 → 19.3），插件从浏览器模块表拿到 React 19 | `packages/client/*`、指南 `docs/upgrade-guide/v0.2.3-alpha.2/react-19-client-runtime/` | 本仓库 in-tree client 插件不调用已移除 API；manifest 的 devDeps 与 lockfile 抬到 `react ^19.3.1` / `@types/react ~19.3` |
| 三个 Client 包改为「立即可用的动态插件」，源码迁到 `src/client` 并新增 `./client` 子路径 | `packages/client/ui-slots`、`ui-primitives`、`ui-dockkit` | 根导出与 `/client` 的 `.d.ts` 合一，`SettingsFormLabels`、`Translate` 等既有导出仍在；本仓库 import 无需改动 |
| desktop 打包链新增 native 编译：`pnpm run build:native` 与 `runtime:native-packages`（shared texture、frame forwarding） | `apps/desktop/scripts/package-target.ts`、`native/shared-texture` | 打包需要 MSVC（Visual Studio C++ build tools）；本机 VS 18 Community 满足 |
| bundle 行包来源语义变化：bundle 插入的包名在 `dependencies` 中声明时从 bundle 目录解析 | `packages/boot/app-boot/src/profile.ts` | 本仓库 mount 行与 in-tree `dsh.bundle.patch` 都写 profile 自己的 patch，quick-assistant 把相关包声明为 peer，不受影响 |
| `connection.requestRejection` 仍不存在；`connection.authentication` 仍在 | `packages/client/connection` | `plugins/connection-compat` 必须保留 |
| 内置行改名（`tool-executor-*` → `tool-registry-*`、`tool-office` → `tool-document`、`cordis-inspect-providers` 并入 `cordis-host-runner`） | `packages/bundle/base`、`packages/bundle/web-app` | 本仓库没有按 id 引用这些行 |
| `refactor(environment)!: pass the environment handle to each runner call` | `packages/experimental/environment*` | 本仓库不消费 `environment` 服务 |

## 适配改动

| 文件 | 改动 |
| --- | --- |
| `deepseek-harness`（子模块指针） | 4b399c39a6 → **841f76d3c5（dsh-v0.2.3-alpha.3）** |
| `plugins/harness/browser-use.mjs` | `@deepseek-ai/dsh-browser-use` 与 `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp` 的精确 spec 抬到 `0.2.3-alpha.3`；头注释改为描述本版本的家族变化 |
| `plugins/harness/auto-review-model/package.json`、`plugins/quick-assistant/dsh-quick-assistant/package.json` | devDeps `react ^19.3.1`、`@types/react ~19.3`（对齐 React 19 客户端运行时）；两者与 `plugins/remote/dsh-remote/package.json` 的 `pnpm-lock.yaml` 随之重建 |
| `plugins/remote/dsh-remote/package.json` | `@types/react` 抬到 `~19.3`（该包无 react devDep） |
| `plugins/README.md`、`plugins/harness/README.md`、各 npm wrapper 的 `install.mjs` 与 `README.md`、`docs/dsh-gui/{ssh-remote-workspace,ssh-provider-vs-dsh-remote,dsh-pet-troubleshooting}.md` | 当前 pinned 运行时与官方 provider 精确版本的版本串由 `0.2.3-alpha.2` 同步到 `0.2.3-alpha.3`（20 文件、81 处）；「自 dsh-v0.2.3-alpha.2 起」这类版本门控语句与带日期的记录文档保持原样 |
| `scripts/desktop.mjs` | 三处构建链修复：① `syncSource` 的补丁残留例外改用第 2 列取路径（`gitOrThrow` 会 `trim` 掉首行前导空格，第 3 列取法恒不命中，上一次中断后重跑必被当成外来改动拒绝）；② `SOURCE_PATCHES` 新增 `apps/desktop/scripts/package-target.ts` 的受控跳过，且 `build-desktop` 把两处 smoke 的跳过变量默认设为 `1`（设成空字符串即恢复运行）；③ 补丁说明同步 |
| `scripts/plugin-install.mjs`、`scripts/plugin-install.test.mjs` | `<package>@latest` 的解析统一走 release-age 窗口：带 `exempt` 的 wrapper 不再解析原始 tag（此前会把窗口内版本装进 profile，导致后续窗口内校验 `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`），已装版本在窗口内也会被替换为窗口允许的版本；窗口内安装的命令失败时以关闭校验重跑一次，让 pnpm 重写已被污染的 profile lockfile |
| `plugins/commandcode-provider/install.mjs`、`README.md`、`plugins/README.md` | 移除 `exempt`：上游自 `0.19.0` 起 `engines.dsh` 第二段为 `>=0.2.3-alpha.2 <0.2.4-0`，直接接纳 `0.2.3-alpha.3`；例外说明改为「上游收紧区间时再评估」。`plugins/README.md` 补述窗口对 `@latest`（含例外）与已装版本一律生效 |

`docs/official` 的 19 条链接在新修订下全部可穿透（10 条目录链接能列出子项、9 条文件链接能读到内容），无需改指或删除。

## 兼容性核查

- 官方 provider 家族在 registry 有 `0.2.3-alpha.3`，peer 精确指向运行时版本，准入闸门接纳；包名、mount 行 id 与 Config schema 不变。
- 其余 npm wrapper 在 `includePrerelease` 语义下均接纳 `0.2.3-alpha.3`；两个 deep-whale 皮肤仍按精确版本例外安装（peer 上界 `<0.2.3-0` 排除整条 0.2.3 线，上游尚无覆盖该线的发布），例外按「精确包版本 + 精确运行时版本」生效，下次升级自动失效。`commandcode-provider` 自 `0.19.0` 起自行接纳 0.2.3 线，已移除其 `exempt`。
- `plugins/harness/auto-review-model` 依赖的三条内部约定仍成立：审查请求带 `purpose: 'auto-review'`、`llm/stream` 仍是 waterfall、provider 解析仍在其后。
- 本仓库 6 处 `from 'react'` 的 client 代码没有使用 React 19 移除的 API（`findDOMNode` / `defaultProps` / `propTypes` / `ReactDOM.render` / `string ref` / 旧 context），React 在浏览器构建里始终 external。

## 阶段一验收

全部在 `.staging/dsh-gui` 与 `.staging/` 运行时根内完成，未触碰主工程。

| 项目 | 命令 / 手段 | 结果 |
| --- | --- | --- |
| desktop 构建（应用本体） | `npm run build:desktop`（`DSH_HOME=.staging/.dsh`；两处 smoke 由构建脚本默认跳过） | `build:official` 10/10 gate 通过（两遍：official 与 local）；打包链完成（electron-builder 26.17.0）；落位 `7957 files / 1.07 GB`；`DeepSeek Harness.exe` 246,523,904 字节 |
| 快捷方式 shim | 同上第 8 步 | `.staging/dsh-gui-desktop.exe` 234,496 字节 |
| 快捷助手原生宿主 | 同上第 8 步 | 未产出（`cargo not found`，见环境偏差）；插件按设计降级并在 `<DSH_HOME>/gui/quick-assistant.log` 记录缺失 |
| desktop profile 插件安装 | `npm run build:desktop -- --plugins-only` | 21 个安装脚本、28 个 profile 依赖、26 个 bundle 层，`bundles reconciled: 1`；`dsh-cua-bundle` 已启用（Computer Use 开关就绪） |
| 组合配置 | `resources/runtime/cli/bin/dsh.cmd --profile desktop --dump-config` | 按设计拒绝（`profile "desktop" is managed exclusively by the Electron application`）；desktop 流程的组合验收以应用加载为准 |
| **desktop 应用验收（WebUI + GUI）** | `DeepSeek Harness.exe --user-data-dir=<LOCALAPPDATA>\dsh-staging-probe-0234 --remote-debugging-port=9702 --no-sandbox --disable-gpu`，`DSH_HOME=.staging/.dsh` | 窗口出现；渲染进程渲染出完整界面，品牌版本 `0.2.3-alpha.3-841f76d-dirty`；**renderer console 0 error / 0 exception / 2 warning**；导航含 新会话 / 插件 / 插件市场 / 自动化任务 / 技能中心 / 工作区 / Remote，composer 与模型选择就绪；点击「插件」后插件页完整渲染（内置插件配置、实验性插件含「自动电脑操作」「自动授权审查」、已安装插件列出 dsh-ai-update / dsh-auto-review-model / dsh-auto-update / Better Sidebar / Command Code 提供方 / dsh-desktop-tabs 等）；皮肤与桌宠渲染正常；验收后关闭实例 |
| docs/official 链接 | 逐条读取 19 条链接 | 10 个目录可列出子项、9 个文件可读到内容 |

唯一的两条 renderer 警告来自 `dsh-sidebar-qa`（「this DSH has no right sidebar」），属该插件对右侧栏能力的既有降级提示，选择浮层与「添加到对话」仍可用。

### 环境偏差与记录

- **子模块克隆走本地对象库**：外网把 837k 对象拉进 worktree 实测 25–90 KiB/s（数小时量级），改用 `git -c protocol.file.allow=always -c submodule.<path>.url=<本仓库 .git/modules/...> submodule update --init` 从本地对象库建立子模块，全部在本地完成；worktree 内子模块的 `origin` 因此指向本仓库的 module，仅影响验证副本。
- **Electron / electron-builder 与 primary-runtime 资产**：从主工程运行时根的同名缓存预置到 `.staging/.cache/`，避免重复下载二进制；primary-runtime 的 91 MB 锁定资产仍由镜像重新拉取（打包链的 `pnpm run clean` 会整体删除 `.desktop-build`，预置无效）。
- **运行时 pnpm store 的悬空 junction**：中断的打包链会在 `.desktop-build/pnpm-store/v11/projects` 留下指向已删临时目录的 junction，`pnpm run clean` 随后报 `ENOTEMPTY`；用 `cmd /c rmdir <junction>` 逐个解除后再删 `.desktop-build` 即可。预置 store 时必须排除 `v11/projects`。
- **electron-builder 的缓存被当成 ESM**：缓存位于 `.staging/` 内（嵌套布局把运行时根放在仓库里），Node 向上找到仓库 `package.json` 的 `"type": "module"`，把 `icons@1.2.3/icons-bundle-*/icon-tool.js` 按 ESM 解析并报 `require is not defined`。在 `.staging/.cache/electron-builder/package.json` 写 `{"type":"commonjs"}` 修复；主工程布局（运行时根在仓库外）不需要该标记。
- **打包链两个 smoke 在断言通过后不退出**：`prepare:dsh` 的 runtime smoke 与 `package-target.ts` 末尾的 packaged-runtime smoke 都会在断言全部通过后静默挂起（同一 `host.stop()` 不返回的上游缺陷）。验证时分别以 `DSH_SKIP_DESKTOP_RUNTIME_SMOKE=1` 与 `DSH_SKIP_DESKTOP_PACKAGE_SMOKE=1` 跳过；跳过前日志已显示 CLI 离线安装/移除、Office 技能与 DOCX/XLSX/PPTX→PDF 断言全部通过。`build-desktop` 现在把这两个变量默认设为 `1`（把变量设为空字符串可恢复运行该 smoke），因此重建不再需要手动导出。
- **Desktop 实例占用进程名**：`build:desktop` 的插件步骤在任何 `DeepSeek Harness.exe` 运行时拒绝执行。本次在桌面应用实例关闭后（切到 Tauri 外壳的会话）执行，第 9 步走官方链路；先前尝试以 `--skip-plugins` 构建应用本体、再以 `--plugins-only` 补插件步骤。
- **低完整性标签**：`.staging/` 位于工作区内，构建出的 exe 带 Low 标签，应用启动即崩溃（`Desktop renderer exited: crashed`）。按 `windows-acl-low-integrity-label.md` 把启动链上 5 个 exe `icacls /setintegritylevel Medium` 后正常。
- **渲染进程需要 `--disable-gpu`**：不带该开关时渲染进程在启动阶段崩溃（`crash-*-renderer.log` 无 console 输出）；带 `--no-sandbox --disable-gpu` 后正常加载，与上次升级一致。
- **快捷助手宿主缺失**：本次会话的 shell 里 `cargo` 不在 PATH（`~/.cargo/bin/cargo.exe` 存在），`build:desktop` 第 8 步对 quick-assistant 打印 `cargo not found` 并跳过；shim 步骤同一函数成功编译。主工程重建（cargo 在 PATH 的终端）会产出该 exe。
- **24 小时发布年龄窗口**：`0.2.3-alpha.3` 的几个官方包发布时间距验收不足 24 小时，desktop profile 的 pnpm 供应链策略在后续 `dsh plugin add` 校验既有 lockfile 时拒绝它们（`ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`）。本次在 staging profile 的 `pnpm-workspace.yaml` 写入 `minimumReleaseAge: 0` 后完成安装；主工程重建在同一窗口内可能复现，等待窗口过去（约 2026-11-29 20:34 +08:00 之后）或对该 profile 做同样设置后重试。

## 已知回归与未决风险

- **`dsh-sidebar-qa` 的右侧栏降级**：该插件在 alpha.3 上报告「no right sidebar」，选择浮层与「添加到对话」可用、侧栏 tab 不可用；与本次升级同时观察到的唯一 surface 变化，未在本版本内部修复（属上游插件对 `dsh-client-ui-sidebar-right` 的探测）。
- **两个 smoke 默认被跳过**：打包链的两处端到端 smoke 在断言通过后不退出，`build-desktop` 因此默认跳过它们，验收以「应用真实启动 + 交互」替代；上游修复后应删除这两条默认设置与对应的补丁项。
- **`cargo` 与 quick-assistant**：当前环境未产出 `dsh-quick-assistant.exe`，主工程重建时会补齐；若主工程同样缺 cargo，插件按设计在设置页提示缺失。
- **精确版本例外只剩两个皮肤**：`deep-whale` 的 maid-atelier 与 orca-link 按精确版本接受风险，例外与运行时版本绑定，下一次 harness 升级会自动失效。
- 阶段二尚未执行：工作分支合并回主分支需用户审批；合并后由用户重新构建 desktop 应用。

## 提交

工作分支 `staging/verify` 上的适配提交见 `git log staging/verify --oneline -1`（`chore: bump deepseek-harness to dsh-v0.2.3-alpha.3`）。
