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
 * 准入：当前 release-age 窗口选中的 1.89.1（registry latest 1.89.3 仍在 24h
 * 窗口内）以 `engines.dsh >=0.1.0-rc.7` 接纳 pinned 的 `dsh-v0.4.1-alpha.1`；其
 * `@deepseek-ai/dsh-settings` peer 析取含 `^0.4.0-alpha.1`，也覆盖 0.4 线，因此
 * 无需 `exempt`。
 *
 * Target: `$DSH_HOME/profiles/web/`. `DSH_HOME` is pinned to `<runtime-root>/.dsh`
 * by the desktop shell; this script honors an explicit `DSH_HOME` override
 * (the build passes one) and otherwise pins the same runtime-root default.
 */

import { installNpmPlugin } from '../../scripts/plugin-install.mjs'

await installNpmPlugin({
  id: 'plugin-market',
  packageSpec: 'dshmarket@latest',
})
