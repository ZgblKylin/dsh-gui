#!/usr/bin/env node
/**
 * install.mjs — install the `commandcode-provider` plugin into the web profile.
 *
 * 来源：npm 发布包 `@mars-sea/dsh-commandcode-provider`，spec 为
 * `@mars-sea/dsh-commandcode-provider@latest`：安装时由共享流水线把该 tag 解析
 * 成 registry 上最新一个已过 release-age 窗口的精确版本并安装，已装同一版本时
 * 跳过，因此上游发布新版本后重跑本脚本即可升级，仓库内不维护版本号。
 *
 * 包声明 `dsh.bundle.patch`，`dsh plugin add` 会把它 reconcile 进
 * `dsh.profile.bundles`，其 `cordis.patch.yml` 插入 entry（id
 * `llm-commandcode`，name `@mars-sea/dsh-commandcode-provider`）；本脚本不写手工
 * insert（那会 double-mount）。
 *
 * 准入：自 0.19.0 起包以 `engines.dsh` 声明
 * `>=0.2.2-rc.1 <0.2.3-0 || >=0.2.3-alpha.2 <0.2.4-0`：两段分别覆盖 0.2.2 线与
 * 0.2.3 线，上界 `<0.2.4-0` 不接纳本仓库 pin 的 harness `dsh-v0.3.0-alpha.1`。
 * 上游尚无覆盖 0.3 线的发布，因此本 wrapper 传 `exempt` 按精确版本接受风险；
 * 例外按「精确包版本 + 精确运行时版本」生效，下一次 harness 升级自动失效。上游
 * 放宽区间后删掉 `exempt` 即可（见 plugins/README.md 的例外说明）。
 *
 * Target: `$DSH_HOME/profiles/web/`. `DSH_HOME` is pinned to `<runtime-root>/.dsh`
 * by the desktop shell; this script honors an explicit `DSH_HOME` override (the
 * build passes one) and otherwise pins the same runtime-root default.
 */

import { installNpmPlugin } from '../../scripts/plugin-install.mjs'

await installNpmPlugin({
  id: 'commandcode-provider',
  packageSpec: '@mars-sea/dsh-commandcode-provider@latest',
  exempt:
    'The current @mars-sea/dsh-commandcode-provider release declares engines.dsh '
    + '>=0.2.2-rc.1 <0.2.3-0 || >=0.2.3-alpha.2 <0.2.4-0, whose <0.2.4-0 upper bound '
    + 'excludes the pinned dsh-v0.3.0-alpha.1 runtime, and upstream has published no '
    + 'release covering the 0.3 line; the exact version is accepted as risked until '
    + 'upstream widens the range. The exemption is keyed by exact package version and '
    + 'exact runtime version, so the next harness upgrade invalidates it.',
})
