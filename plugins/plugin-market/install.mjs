#!/usr/bin/env node
/**
 * install.mjs — install the `dshmarket` plugin into the web profile.
 *
 * 来源：npm 发布包 `dshmarket`，spec 为 `dshmarket@latest`：安装时由共享流水线
 * 查询 registry 的 latest 精确版本并安装该版本，已装同一版本时跳过，因此上游发布
 * 新版本后重跑本脚本即可升级，仓库内不维护版本号。包声明 `dsh.bundle.patch`，
 * `dsh plugin add` 会把它 reconcile 进 `dsh.profile.bundles` 并由 bundle 层自行
 * 挂载，因此本脚本不写手工 insert（那会 double-mount）。
 *
 * 准入：harness 0.3.0-alpha.1 的闸门按包声明的 dsh 依赖判定——有 `engines.dsh`
 * 时只看它，否则看 `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` peer。
 * `dshmarket`（1.88.0）的 `@deepseek-ai/dsh-settings` peer 是多段析取，最高一段
 * `^0.2.3-alpha.1` 的上界 `<0.3.0-0` 不接纳本仓库 pin 的 `dsh-v0.3.0-alpha.1`；
 * 上游尚无覆盖 0.3 线的发布，因此本 wrapper 传 `exempt` 按精确版本接受风险。例外
 * 按「精确包版本 + 精确运行时版本」生效，下一次 harness 升级自动失效；上游放宽
 * 区间后删掉 `exempt` 即可。
 *
 * Target: `$DSH_HOME/profiles/web/`. `DSH_HOME` is pinned to `<runtime-root>/.dsh`
 * by the desktop shell; this script honors an explicit `DSH_HOME` override
 * (the build passes one) and otherwise pins the same runtime-root default.
 */

import { installNpmPlugin } from '../../scripts/plugin-install.mjs'

await installNpmPlugin({
  id: 'plugin-market',
  packageSpec: 'dshmarket@latest',
  exempt:
    'The current dshmarket release declares its @deepseek-ai/dsh-settings peer as a '
    + 'disjunction whose highest branch ^0.2.3-alpha.1 still excludes the pinned '
    + 'dsh-v0.3.0-alpha.1 runtime, and upstream has published no release covering the '
    + '0.3 line; the exact version is accepted as risked until upstream widens the '
    + 'range. The exemption is keyed by exact package version and exact runtime '
    + 'version, so the next harness upgrade invalidates it.',
})
