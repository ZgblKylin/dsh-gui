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
 * 准入：当前 0.21.6 发布的 `engines.dsh` 为
 * `>=0.2.2-rc.1 <0.2.3-0 || >=0.3.0-alpha.1 <0.3.1-0 || >=0.4.0-alpha.1 <0.4.1-0`，
 * 接纳本仓库 pin 的 harness `dsh-v0.4.0-rc.1`，因此无需 `exempt`。其
 * `@deepseek-ai/dsh*` peer 仍只枚举到 0.4.0-alpha.1；准入闸门在有 `engines.dsh`
 * 时只按该字段判定，peers 滞后列为残余风险（见 plugins/README.md）。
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
