#!/usr/bin/env node
/**
 * install.mjs — install the `dsh-pause` plugin into the selected profile.
 *
 * 来源：npm 发布包 `dsh-pause`（上游 `better-er/dsh-pause`），spec 为
 * `dsh-pause@latest`：安装时由共享流水线查询 registry 的 latest 精确版本并安装
 * 该版本，已装同一版本时跳过，因此上游发布新版本后重跑本脚本即可升级，仓库内
 * 不维护版本号。本 wrapper 不引入 git submodule、不构建：发布包已含预构建的
 * `lib/index.js`（host 半）与 `lib/client.js`（browser 半）。
 *
 * 功能：「DSH·暂停」。host 半监听 `agent/pre-step` waterfall，在模型完成一轮工具交互、
 * 正要发出下一次请求之前卡住（每个 turn 的首次请求 step 为 1，永不暂停），暂停期间
 * composer 保持可用，模型侧不感知；主输入框裸 Enter 或暂停控件都放行，草稿非空时作为
 * steer 插话随本次请求一并发出。browser 半经 `conversation.input.right` slot 在
 * composer 工具行渲染开关与暂停控件。会话开关默认关闭（Config `defaultEnabled`），
 * 可在 composer 逐会话开启；宿主 RPC 走插件向 webServer 自注册的 `/dsh-pause` 前缀
 * 路由（复用 connection 的信任判定与浏览器鉴权），不碰 DSH 源码。
 *
 * 挂载：包声明 `dsh.bundle.patch`（`cordis.patch.yml` 插入 entry id `dsh-pause`、
 * name `dsh-pause`），因此 `dsh plugin add` 会把它 reconcile 进
 * `dsh.profile.bundles`，由 bundle 层自己挂载——本脚本不写手工 `cordis.patch.yml`
 * insert（那会 double-mount）。
 *
 * 准入：manifest 没有 `engines.dsh`，app-boot 闸门逐条比对 `@deepseek-ai/dsh*` peer：
 * 当前 0.1.11 发布的 `@deepseek-ai/dsh`、`dsh-llm`、`dsh-client-connection`、
 * `dsh-client-ui-conversation`、`dsh-client-ui-renderer`、`dsh-client-ui-slots` 都声明
 * `^0.3.0-rc.1`（等价 `>=0.3.0-rc.1 <0.4.0-0`，按 includePrerelease 判定），上界不接纳
 * 本仓库 pin 的 harness `dsh-v0.4.0-rc.1`。0.1.12 已把六条 peer 改为
 * `^0.4.0-rc.1` 接纳 rc.1，但仍在 24 小时 release-age 窗口内，因此本 wrapper
 * 为当前选中的 0.1.11 传 `exempt` 按精确版本接受风险；过窗后重跑会选中 0.1.12
 * 并可删 `exempt`。例外按「精确包版本 + 精确运行时版本」生效，下一次 harness
 * 升级自动失效。
 *
 * 路由围栏依赖的 `connection.requestRejection` 在 dsh 0.2.3 已被移除，本工程的
 * `plugins/connection-compat` 在同一 host 上把它按 `connection.admit()` 重新装回；
 * 0.4.0-rc.1 仍只有 `admit`，两个插件因此仍是成对依赖，卸载本插件或
 * connection-compat 都会让 `/dsh-pause` 路由失败。
 *
 * 两处声明与当前运行时的差异，均不影响加载：
 * - `engines.node` 声明 `>=26.3.1`，与 harness 自己的 `^24.22.3 || >=26.13.1` 不同。
 *   profile 的 pnpm 未开 `engine-strict`，安装只告警不拒绝；发布产物不依赖 Node 26
 *   专有 API。
 * - `dsh.client.inject` 列出 `@deepseek-ai/dsh-client-runtime`，该包早已不存在。
 *   `dsh.client.inject` 是 informational 的包名边缘（preflight 展示与 HMR 对比），
 *   不参与 entry 激活排序，组合与客户端加载都会跳过缺席的行；插件真正的依赖是
 *   Cordis 服务 inject——host 半 `connection` / `agents`，浏览器半 `slots` /
 *   `connection` / `conversation`，这些服务随 base 与 web-app bundle 就绪。
 *
 * npm 包名会由共享流水线登记到 `<DSH_HOME>/gui/npm-installs.json`，桌面壳的更新
 * 检查据此区分 npm 安装与源码安装（见 `scripts/plugin-install.mjs` 的
 * `recordNpmInstall`）。
 *
 * Target：`$DSH_HOME/profiles/<profile>`（`DSH_PLUGIN_PROFILE` 选择 profile，默认
 * `web`）。`DSH_HOME` 由桌面壳钉到 `<runtime-root>/.dsh`；显式覆盖由共享流水线处理。
 */

import { installNpmPlugin } from '../../scripts/plugin-install.mjs'

await installNpmPlugin({
  id: 'dsh-pause',
  packageSpec: 'dsh-pause@latest',
  exempt:
    'The dsh-pause 0.1.11 release selected by the release-age window declares six '
    + '@deepseek-ai/dsh* peers at ^0.3.0-rc.1, whose <0.4.0-0 upper bound excludes '
    + 'the pinned dsh-v0.4.0-rc.1 runtime. The 0.1.12 latest widens them to '
    + '^0.4.0-rc.1 but is still inside the 24h window. The exact version is accepted '
    + 'as risked until the window admits 0.1.12. The exemption is keyed by exact '
    + 'package version and exact runtime version, so the next harness upgrade '
    + 'invalidates it.',
})
