#!/usr/bin/env node
/**
 * install.mjs — install the `skill-mcp-center` plugin into the selected profile.
 *
 * 从 npm 安装 `@max-null/dsh-skill-mcp-center`，spec 为
 * `@max-null/dsh-skill-mcp-center@latest`：安装时由共享流水线查询 registry 的
 * latest 精确版本并安装该版本，已装同一版本时跳过，因此上游发布新版本后重跑本
 * 脚本即可升级，仓库内不维护版本号。
 *
 * 本 wrapper 不引入 git submodule：包以发布形态提供预构建的 `dist/`（host 半）与
 * `client.js`（browser 半），没有构建步骤，仓库侧的 `install.mjs` 是唯一来源。
 *
 * 功能：设置页新增「Skill & MCP」分区，用于浏览、启停与删除 skills，以及增删、
 * 启停 `mcp-client` 服务器（经 `ctx.loader` 热应用）；安装 `dsh-better-sidebar`
 * 时另在右侧栏提供 MCP 实时状态面板（可选 peer，本工程未安装）。
 *
 * host 半的 `inject` 为 `loader`、`tools`，并从 `ctx.skills` 读取技能目录。包声明
 * `dsh.bundle.patch`，其 `cordis.patch.yml` 插入 entry（id `skill-mcp-center`，
 * name `@max-null/dsh-skill-mcp-center`），因此 `dsh plugin add` 会把它 reconcile
 * 进 `dsh.profile.bundles` 并由 bundle 层自挂载——本脚本不写手工 insert（那会
 * double-mount）。
 *
 * 准入：manifest 没有 `engines.dsh`，app-boot 闸门逐条比对 `@deepseek-ai/dsh*`
 * peer：当前窗口选中的也是 registry latest 的 0.8.5 发布的 `dsh-skill`、`dsh-tools`、
 * `dsh-client-connection` 为
 * `>=0.1.1-rc.1 <0.3.0 || >=0.3.0-rc.2 <0.4.0-0 || >=0.4.0-alpha.1 <0.4.1-0`，
 * 上界 `<0.4.1-0` 仍不接纳本仓库 pin 的 `dsh-v0.4.1-alpha.1`，上游尚无更新版本；
 * wrapper 为当前选中的 0.8.5 传 `exempt` 按精确版本接受风险。例外随下一次 harness
 * 升级自动失效。
 *
 * npm 包名会由共享流水线登记到 `<DSH_HOME>/gui/npm-installs.json`，桌面壳的更新
 * 检查据此区分 npm 安装与源码安装（见 `scripts/plugin-install.mjs` 的
 * `recordNpmInstall`）。
 *
 * Target: `$DSH_HOME/profiles/<profile>`（`DSH_PLUGIN_PROFILE` 选择 profile，默认
 * `web`）。`DSH_HOME` 由桌面壳钉到 `<runtime-root>/.dsh`；build 传入的显式覆盖由
 * 共享流水线处理。
 */

import { installNpmPlugin } from '../../scripts/plugin-install.mjs'

await installNpmPlugin({
  id: 'skill-mcp-center',
  packageSpec: '@max-null/dsh-skill-mcp-center@latest',
  exempt:
    'The @max-null/dsh-skill-mcp-center 0.8.5 release selected by the release-age '
    + 'window (also the registry latest) declares its @deepseek-ai/dsh* peers as '
    + '>=0.1.1-rc.1 <0.3.0 || >=0.3.0-rc.2 <0.4.0-0 || >=0.4.0-alpha.1 <0.4.1-0, '
    + 'whose <0.4.1-0 upper bound excludes the pinned dsh-v0.4.1-alpha.1 runtime, '
    + 'and upstream has published no newer release. The exact version is accepted '
    + 'as risked until upstream widens the range. The exemption is keyed by exact '
    + 'package version and exact runtime version, so the next harness upgrade '
    + 'invalidates it.',
})
