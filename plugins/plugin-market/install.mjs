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
 * 准入：1.88.10 的 `@deepseek-ai/dsh-settings` peer 已加入 `^0.4.0-alpha.1`，
 * 但该版本尚在 24 小时 release-age 窗口内，构建实际选择的是 1.88.8；其 peer
 * 析取只到 `^0.3.0-alpha.1`，上界 `<0.4.0-0` 不接纳 pinned 的
 * `dsh-v0.4.0-alpha.1`。wrapper 因此传 `exempt` 按精确版本接受风险，待窗口放行
 * 1.88.10 后即可删除。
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
    'The dshmarket release selected by the release-age window (1.88.8 while 1.88.10 is '
    + 'inside the window) declares an @deepseek-ai/dsh-settings peer disjunction ending at '
    + '^0.3.0-alpha.1, which excludes the pinned dsh-v0.4.0-alpha.1 runtime; 1.88.10 adds '
    + '^0.4.0-alpha.1 but is not yet installable under the 24h window. The exact version is '
    + 'accepted as risked until the window admits 1.88.10. The exemption is keyed by exact '
    + 'package version and exact runtime version, so the next harness upgrade invalidates it.',
})
