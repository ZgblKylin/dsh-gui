# harness 升级：dsh-v0.3.0-rc.1 → dsh-v0.3.0-rc.2

本文件记录把工程基座 `deepseek-harness` 从 `dsh-v0.3.0-rc.1` 推进到 `dsh-v0.3.0-rc.2` 的改动。验证在仓库内 worktree `.staging/dsh-gui`（工作分支 `staging/verify`）完成，主分支未改动；阶段二合并需用户审批。本次按用户要求只做顶层仓库脚本与文档的同步，不做兼容性审查、不重跑构建与 WebUI / GUI 验收。

## 目标修订与发布状态

| 项 | 旧修订 | 新修订 | npm |
| --- | --- | --- | --- |
| deepseek-harness | dsh-v0.3.0-rc.1（bb6cdc3826） | **dsh-v0.3.0-rc.2**（3c8592f541） | `@deepseek-ai/dsh` 的 `latest` 与 `next` dist-tag 都指向 `0.3.0-rc.2` |
| 官方 provider 家族（browser-use / playwright-mcp / sidechat / cua-windows） | 0.3.0-rc.1 | **0.3.0-rc.2** | 各包已发布 `0.3.0-rc.2` |

`harness.json` 保持 `{"runtime":"npm","version":null}`。

## 区间规模与上游要点

rc.1..rc.2 共 68 个提交、4112 个文件改动。与本仓库直接相关的变化：

| 改动 | 位置 | 影响 |
| --- | --- | --- |
| Computer Use 转为内置插件：`@deepseek-ai/dsh-web-app` 以 `cua.patch.yml` 提供 `ui-cua` 与 `cua-runtime` 分组（含 `cua-provider-registry`、平台提供方、`frame-forwarding`、`app-cast`、`cua-animations`），由 `cuaEnabled` 与 `ui-cua.enabled` 控制，默认关闭 | `packages/bundle/web-app/cua.patch.yml`、`packages/computer-use/cua` | 旧的可选 bundle `@deepseek-ai/dsh-cua-bundle` 退役并从安装中移除；`cua-windows.mjs` 必须改写成打开 `ui-cua.enabled` 并清掉旧 bundle 选择，不能继续把退役包名写进 profile |
| profile 启动时自动迁移旧的 CUA bundle 选择：移出 `dsh.profile.bundles` / `dependencies`，`ui-cua` 缺省补 `enabled: true` | `packages/boot/app-boot/src/migrate-cua.ts` | 已有 profile 在 rc.2 首次启动时会被自动迁移到 `ui-cua.enabled: true` |
| 上游生成文件退场：`docs/event-producer-consumer*.md` 不再提交，改为按需运行 `pnpm gen-doc-graphs --print=event-producer-consumer` 输出 | `docs/architecture.zh.md`、`scripts/gen-doc-graphs.ts` | `docs/official/event-producer-consumer.md` 成为悬空链接，需要删除；`AGENTS.md` 的对应条目同步移除 |
| 其他：CUA 原生包移入 `packages/computer-use/`（上游升级指南 `v0.3.0-rc.2/cua-native-cleanup` 只针对源码构建目录清理） | `packages/computer-use/*` | 对本仓库无额外操作 |

## 适配改动

| 文件 | 改动 |
| --- | --- |
| `deepseek-harness`（子模块指针） | bb6cdc3826 → **3c8592f541（dsh-v0.3.0-rc.2）** |
| `plugins/harness/browser-use.mjs` | 两个精确 spec 抬到 `0.3.0-rc.2`；注释里的版本描述同步 |
| `plugins/harness/sidechat.mjs` | 精确 spec 抬到 `0.3.0-rc.2` |
| `plugins/harness/cua-windows.mjs` | 改写：不再把已退役的 `@deepseek-ai/dsh-cua-bundle` 写进 `dsh.profile.bundles`；改为从 profile 移除该退役 bundle 与同名 `dependencies` 项，并在 `cordis.patch.yml` 的顶层 `- id: ui-cua` 覆盖行写入或更新 `config.enabled: true`（保留 `blockSystemInput` 等既有键，支持块状与单行 flow 映射，无 patch 时新建行）；继续清理 `cua-windows` 行的旧 `helperPath` 覆盖 |
| `plugins/harness/README.md` | Computer Use 章节、用法与卸载段、文件表与开头概述改写为「内置插件 + `ui-cua.enabled` + 退役 bundle 迁移」的模型 |
| `plugins/harness/wsl-workarounds.mjs` | 头注释改为内置插件的说法 |
| `plugins/README.md` | 中英文 Computer Use 段落同步新模型（`cua.patch.yml` 七行、`ui-cua.enabled` 开关、退役 bundle 自动迁移、Windows 上 `cua-windows.mjs` 的职责） |
| 六个 npm wrapper 的 `exempt` 理由与注释、`plugins/README.md` 与各插件 README、`docs/dsh-gui/{ssh-remote-workspace,ssh-provider-vs-dsh-remote,dsh-pet-troubleshooting}.md` | 当前 pinned 运行时由 `0.3.0-rc.1` 同步到 `0.3.0-rc.2`；顺带修正 `ds-harness-remote` peer 末段写作 `>=0.3.0-rc.1` 的笔误（实际声明是 `>=0.3.0-alpha.1`），删除 `dsh-pet` wrapper 里上一轮留下的「接口核查」句子 |
| `docs/official/event-producer-consumer.md`、`AGENTS.md` | 删除悬空链接与 `docs/official` 清单中的对应条目 |

## 本次验证范围与结果

按用户要求跳过兼容性审查与完整验收（未运行 `npm run build:desktop`、未启动 WebUI / desktop 验收实例）。已做的轻量检查：

- `node --check` 通过：`plugins/harness/cua-windows.mjs`、`browser-use.mjs`、`sidechat.mjs`、`wsl-workarounds.mjs` 与修改过的各 npm wrapper（`dsh-pet`、`dsh-pause`、`dsh-you-should-know`、`commandcode-provider`、`plugin-market`、`deep-whale`、`ds-harness-remote`、`skill-mcp-center`、`dsh-web-ui` 的 `install.mjs`）。
- `cua-windows.mjs` 用 worktree 的临时 profile 夹具实测（staging 的真实 profile 先备份、测试后还原）：
  - 旧 profile（`dsh.profile.bundles` 含 `@deepseek-ai/dsh-cua-bundle`）：移除了该 bundle，写入了 `- id: ui-cua` 的 `config.enabled: true`；第二次运行报告 `not listed` / `already set`，幂等。
  - 已有 `ui-cua` 块状配置（`blockSystemInput: false`）且缺 `enabled`：插入 `enabled: true` 并保留原键。
  - 单行 flow 配置 `config: { blockSystemInput: false, enabled: false }`：规范化为块状并置 `enabled: true`。
  - profile 没有 `cordis.patch.yml`：新建只含 `ui-cua.enabled: true` 的 patch 文件。
- `docs/official` 逐条按链接目标核对：18 条全部可穿透；原本 19 条中唯一的悬空项 `event-producer-consumer.md` 已删除。
- 版本引用扫描：非历史记录文件中已无 `0.3.0-rc.1` 的当前状态引用；`plugins/opencode-session` 的 peer 区间 `^0.3.0-alpha.1` 与 `plugins/quick-assistant` 的 `engines.dsh >=0.2.0-rc.2 <0.4.0-0` 继续覆盖 `0.3.0-rc.2`，本轮未改它们的 package.json 与 lockfile。

## 风险与待确认

- **未经构建与运行验收**：rc.2 的 `cua-windows.mjs` 改写只在夹具上验证了文件改写逻辑；`npm run build:desktop` 与 rc.2 实际启动后 `ui-cua.enabled` 是否使内置 Computer Use 正常加载，需要在主工程重建后确认。若出现异常，回滚点为本提交之前的 `35539b4`。
- **上游自动迁移与 wrapper 迁移的叠加**：rc.2 的 `migrateCuaBundle` 会在启动时处理仍带 `@deepseek-ai/dsh-cua-bundle` 的 profile；本仓库的 wrapper 在安装时先做同样的迁移。两者结果一致（`ui-cua.enabled: true`），幂等。
- **`.harness` 与 staging profile 仍是 rc.1**：本次未重建 worktree 运行时；staging profile 的临时测试已还原。主工程合并后的 `npm run build:desktop` 才会装 `0.3.0-rc.2` 运行时并运行新的 `cua-windows.mjs`。

## 提交

工作分支 `staging/verify` 上的提交：`chore: adapt dsh-gui to deepseek-harness dsh-v0.3.0-rc.2`（26 个文件），随后以 `docs: record the dsh-v0.3.0-rc.2 upgrade` 记录本文件。

## 合并后的修正

主工程合并 rc.2 后首次执行 `npm run build:desktop` 时，`pnpm run clean` 在 `.desktop/source` 中报 `refusing to remove package directories without package.json; unknown entries remain`（`packages/experimental/{app-cast,cua-animations,cua-windows}/native`）。原因即上文「区间规模与上游要点」中的 CUA 目录迁移：复用的检出里旧包目录只剩 `lib` / `node_modules` 与未跟踪的原生构建产物，后者不在 `clean.ts` 的已知残留集合内。处理：删除 `.desktop/source` 中这些旧目录的 `native` 构建产物（以及主工程子模块里残留的 `packages/experimental/cua-windows/native`），`pnpm run clean` 随即通过并移除了四个退役目录。同时发现 `scripts/desktop.mjs` 的 app-cast 构建期补丁仍指向迁移前的 `packages/experimental/app-cast/native/build.mjs`（锚点在新路径 `packages/computer-use/app-cast/native/build.mjs` 仍唯一命中），已改为新路径，并在 `cleanSource` 里加入退役 CUA 原生产物的自动清理，避免复用旧检出的机器再次被 `clean` 中止。
