#!/usr/bin/env node
/**
 * install.mjs — install the `dsh-opencode-go` plugin into the selected profile.
 *
 * 来源：npm 发布包 `dsh-opencode-go`（上游 `Duskriver/dsh-opencode-go`），spec 为
 * `dsh-opencode-go@latest`：安装时由共享流水线把该 tag 解析成 registry 上最新一个
 * 已过 release-age 窗口的精确版本并安装，已装同一版本时跳过；上游发布新版本后
 * 重跑本脚本或下一次构建即可升级，仓库内不维护版本号，也不引入源码检出。
 *
 * 功能：DeepSeek Harness 的 OpenCode Go 模型提供方与设置界面，提供账号池、
 * 额度/用量看板、模型目录、会话配额胶囊与侧栏控制台。发布包已含预构建的
 * `lib/index.js`（host 半）与 `lib/client.js`（browser 半），没有构建步骤。
 *
 * 挂载：包声明 `dsh.bundle.patch`（`cordis.patch.yml` 插入 entry id `opencode-go`，
 * name `dsh-opencode-go`），`dsh plugin add` 会把它 reconcile 进
 * `dsh.profile.bundles`，由 bundle 层自己挂载——本脚本不写手工
 * `cordis.patch.yml` insert（那会 double-mount）。
 *
 * 准入：当前 release-age 窗口选中的 0.7.15 与 registry latest 0.7.16 的
 * `engines.dsh` 均为 `>=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0`，接纳
 * 本仓库 pin 的 `dsh-v0.4.1-alpha.1`，因此无需 `exempt`。
 *
 * 残余风险：0.7.15 的 `@deepseek-ai/cordis` peer 仍为
 * `~4.2.0 || ~4.2.2-alpha.3`、`@deepseek-ai/schemastery` 仍为旧区间（0.7.16 才加入
 * `~4.3.1-alpha.1` / `~0.4.1-alpha.1`）。这两条是非 dsh peer，不进准入闸门；当前
 * 窗口选中 0.7.15，作为运行期风险记录。
 *
 * Target: `$DSH_HOME/profiles/<profile>`（`DSH_PLUGIN_PROFILE` 选择 profile，默认
 * `web`）。`DSH_HOME` 由桌面壳钉到 `<runtime-root>/.dsh`，显式覆盖由共享流水线
 * 处理。
 */

import { installNpmPlugin } from '../../scripts/plugin-install.mjs'

await installNpmPlugin({
  id: 'dsh-opencode-go',
  packageSpec: 'dsh-opencode-go@latest',
})
