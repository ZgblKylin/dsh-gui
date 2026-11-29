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
 * `>=0.2.2-rc.1 <0.2.3-0 || >=0.2.3-alpha.2 <0.2.4-0`，第二段接纳 0.2.3 线的
 * 预发布，因此本工程 pinned 的 dsh 版本由包自身的声明直接覆盖，不再需要
 * `exempt`。上游若再次收紧区间，`dsh plugin add` 会以数据自身的闸门拒绝并指名
 * 该包，届时按届时的声明重新评估是否传 `exempt`（见 plugins/README.md 的例外
 * 说明）。
 *
 * Target: `$DSH_HOME/profiles/web/`. `DSH_HOME` is pinned to `<runtime-root>/.dsh`
 * by the desktop shell; this script honors an explicit `DSH_HOME` override (the
 * build passes one) and otherwise pins the same runtime-root default.
 */

import { installNpmPlugin } from '../../scripts/plugin-install.mjs'

await installNpmPlugin({
  id: 'commandcode-provider',
  packageSpec: '@mars-sea/dsh-commandcode-provider@latest',
})
