# plugins/

Local DeepSeek Harness plugin wrappers, in the same preset-style layout as
`presets/`: every first-level directory is a **plugin wrapper** that owns an
`install.mjs`. A wrapper installs either published npm packages, each tracking
its registry `latest` at install time (`plugins/harness/` keeps exact
harness-version pins instead), or an in-tree package directory it also owns.
A wrapper may install several npm packages in one script (`better-sidebar` two,
`deep-whale` three, `dsh-web-ui` three). The `harness` wrapper owns the official
dsh-family plugins it installs as one flat group: `browser-use.mjs` installs the
Playwright MCP browser provider (the exclusive `dsh-browser-use` registration
service + the experimental provider — see `harness/README.md`), and
`sidechat.mjs` installs the experimental `/side` side-conversation client
plugin. Computer Use is not installed by any wrapper here: `dsh-v0.2.3-alpha.3` ships it as the
optional bundle `@deepseek-ai/dsh-cua-bundle`, switched on in the plugin page;
on Windows, `cua-windows.mjs` builds the native helper that bundle's provider
needs and turns the bundle on for the profile.
`auto-review-model.mjs` installs the in-tree package
`harness/auto-review-model/`, a model-override layer of this repository (not an
official npm package) that redirects Auto review reviewer requests to a
configured route.
The Auto review bundle the plugin page switches on is a runtime
dependency of the dsh installation and is not installed by any wrapper here;
Agent Teams ships inside the `dsh-web-app` bundle (its old optional bundle is
retired).

```
plugins/
├─ harness/
│  ├─ install.mjs        # entry: loads each plugins/harness/*.mjs installer in order
│  ├─ browser-use.mjs    # Browser Use: exclus. service + Playwright MCP provider
│  ├─ sidechat.mjs      # Side conversations: /side forks into the right Sidebar
│  ├─ cua-windows.mjs    # Computer Use (Windows): build the native helper, enable the cua bundle
│  ├─ auto-review-model.mjs  # Auto review model override: installs the in-tree package
│  └─ auto-review-model/ # in-tree package: reviewer provider/model redirect layer
├─ <id>/
│  ├─ install.mjs        # npm wrapper: installs the npm package(s) at registry latest
│  │                     # in-tree wrapper: builds, links and mounts its package
│  ├─ <package>/         # in-tree package: manifest, sources, docs; absent for npm
│  │                     # wrappers
│  └─ ...                # wrapper-owned extras, e.g. README.md or helper scripts
└─ ...
```

The harness installs plugins into a *profile* (for the web surface, the `web`
profile). `npm run install:plugins` (alias `npm run plugins`) runs every
`plugins/*/install.mjs` in directory-name order. The `harness` wrapper owns no
install of its own: its `install.mjs` only loads the sibling installers
(`browser-use.mjs`, `cua-windows.mjs`, `auto-review-model.mjs`), each of which
also runs standalone. Installers stay flat in that directory; `skills/` (WSL
skill templates) and `auto-review-model/` (the in-tree override package) are its
only subdirectories. Plugin
wrappers delegate the shared pipeline to `scripts/plugin-install.mjs` and
only own their id, package directory, and optional mount entry:

Before any wrapper runs, the build asks the running dsh installation's own
compatibility evaluator which installed direct dependencies the admission gate
rejects and removes them with one `dsh plugin remove`. A harness upgrade leaves
the previous build's plugin family in the profile; without that scan the first
`dsh plugin add` is refused before any wrapper can install its tracked version.
The desktop build runs the same scan for the desktop profile before its plugin
step, using the freshly built source tree as the evaluator. Every removal is
logged with the rejected requirement; a package no wrapper installs stays removed.

1. build the package in place when it declares a `build` script (pinned
   toolchain pnpm + shared store),
2. pin the profile's pnpm store,
3. `dsh plugin --profile web add link:<package dir>`,
4. append an idempotent insert to `.dsh/profiles/web/cordis.patch.yml` —
   the wrapper's explicit `mount` entry when given, else derived from the
   manifest.

npm wrappers (the external plugins in the 安装方式 section below) skip the
local build/link pipeline and call the shared `installNpmPlugin` instead, which
resolves the wrapper's `<package>@latest` spec to the newest registry release
the release-age window allows (24 hours; `DSH_PLUGIN_MIN_AGE_HOURS` overrides
it), runs `dsh plugin --profile web add <package>@<version>` (npm registry)
and lets the package's own `dsh.bundle.patch` reconcile it into
`dsh.profile.bundles` — no manual cordis insert. Such a wrapper keeps no
package checkout in this repository and carries no version number: its script
is the authoritative install target for the current profile and for a fresh
deployment, so re-running it (`node plugins/<id>/install.mjs`) or the next
build installs whatever the registry publishes as latest.

The release-age window applies to every `<package>@latest` wrapper, including
one that carries a version exemption, and to a version already installed: a
release published inside the window is replaced by the newest release the window
allows. A profile lockfile that already holds such a release is rejected by the
next window-checked `dsh plugin` command, so the pipeline rewrites it with the
gate off once instead of failing on every later run.

The app-boot admission gate reads a package's declared dsh requirements against
the running version — its `engines.dsh` range when present, else its
`@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` peer ranges: a package whose declared
range excludes the running version is refused by `dsh plugin add` and its bundle
layer is skipped at boot. `installNpmPlugin`'s `exempt` option
is the only way to keep such a version mounted: the wrapper passes a reason, and
before the install the pipeline grants the profile an exact-version exemption
with `dsh plugin allow-version <spec> --dsh-version <runtime> --accept-risk`,
which writes the accepted risk into the profile's `compatibility.json`. The
exemption is keyed by exact package version and exact runtime version, so the
next harness change invalidates it instead of carrying the accepted risk
forward. On the pinned `dsh-v0.2.3-alpha.3` runtime only the two `deep-whale`
skins pass `exempt` (peer upper bound `<0.2.3-0`): upstream has published no
release covering the 0.2.3 line yet, so their exact versions are accepted until
upstream widens the range. `commandcode-provider` no longer needs one — since
`0.19.0` its `engines.dsh` second range reaches `<0.2.4-0` — and `deep-whale`'s
manager is admitted by its unbounded `>=0.1.7-rc.1` peer. No other wrapper
passes `exempt`: the remaining wrappers' current `latest` packages are admitted
by their own declared ranges. A plugin whose newest release drops that admission
fails the build with its package name — mask it with `DSH_PLUGIN_SKIP` or pass
`exempt` for that exact version until upstream widens the range.

Both paths fast-path an already-satisfied profile. `installNpmPlugin` resolves
the wrapper's spec to an exact version first (see 安装方式), then skips the
`dsh plugin add` entirely when the profile's dependency and `node_modules` copy
are at that version, no foreign nested `node_modules` is left in the package,
and the mount state is intact (the bundle is listed in `dsh.profile.bundles`,
or the wrapper's insert row is in `cordis.patch.yml`). The registry answer is
cached under `<DSH_HOME>/gui/npm-latest.json` — a successful lookup for five
minutes, a failed one for one minute — so a build re-checks only once per
window and an unreachable registry costs one timeout instead of one per
package. `installPlugin` (a `link:` install) always builds the package — its
sources, not a spec, decide what is current — and skips only the dependency
write when the profile already links this exact directory and the mount state
is intact. Use `npm run rebuild` (or `DSH_PLUGIN_REBUILD=1`) to install
everything again even when the profile is already current; the per-plugin mask
switches stay separate (`DSH_PLUGIN_SKIP`, `DSH_PLUGIN_FORCE_INSTALL`).

`DSH_HOME` is pinned to the runtime root's `.dsh` by the desktop shell and by
every install script, so installed plugins land under that directory — the
checkout's parent in the nested layout — and nothing is written to `~/.dsh` or
any global location.

Two package shapes are handled specially:

- **No `build` script** — the package is used as shipped (prebuilt `lib/` or
  config-only): the installer skips `pnpm install` + `pnpm run build` for it.
- **`dsh.bundle.patch` declared** — the package carries its own
  `cordis.patch.yml` bundle layer. `dsh plugin add` reconciles it into the
  profile's `dsh.profile.bundles`, and that layer inserts its entry — the
  installer writes no `cordis.patch.yml` insert (a manual one would
  double-mount it).

Plugins without any of these get a derived mount entry (id from
`dsh.gui.mountId`, else the package name without a leading `dsh-`). A wrapper
may instead pass an explicit `mount` entry that overrides the derived entry,
and the `mount` may also carry a `config` object that the shared pipeline
renders as the row's `config:` block (needed when a plain package's entry
must carry settings). `harness`'s `browser-use` is the only wrapper that mounts
plain packages by hand: its two packages (`@deepseek-ai/dsh-browser-use`,
`@deepseek-ai/dsh-experimental-browser-use-playwright-mcp`) declare no
`dsh.bundle.patch`, so the wrapper mounts them as service + provider insert
rows — only the provider row carries a `config` (`mode: launch` /
`headless: true` / `executablePath`). Computer Use mounts through the official
optional bundle `@deepseek-ai/dsh-cua-bundle`, not through a wrapper here.
Every in-tree wrapper's package declares
`dsh.bundle.patch` and mounts through its own bundle layer. A manual profile
insert for a bundle-declared plugin would double-mount it and fail the plugin
tree with `duplicate loader entry id`.

- **Multiple npm bundles wrapper** — `dsh-web-ui` installs three plugin
  packages of its distribution repo, each at its own registry `latest`
  (the settings bridge is ordered first; per the 安装方式 section below: not
  marked as source installs): `@linxin666/dsh-client-ui-web-ui-settings`,
  `@linxin666/dsh-client-ui-skill-explorer` and `@linxin666/dsh-usage`.
  All three declare `dsh.bundle.patch`, so each mounts through its own bundle
  layer (no manual cordis inserts). The
  `dsh-model-capabilities` package (`@linxin666/dsh-client-ui-model-capabilities`)
  is not installed any more: model input types are declared on the official
  Models page, and its provider-disable archive is an extra layer this wrapper
  no longer carries (see `dsh-web-ui/README.md`). The
  plugin-manager tab (`@linxin666/dsh-client-ui-plugin-manager`) is also not
  installed: the official `@deepseek-ai/dsh-web-app` bundle of the pinned
  harness (dsh-v0.2.3-alpha.3) inserts its own `ui-plugin-manager` loader entry
  with the same id. A duplicate id across bundle layers is not a boot failure —
  the loader reuses one Entry per id and the last row wins — but the surviving
  row would be the upstream package's, and shadowing the official row removes
  the Plugins page seat that the upstream package's own
  `plugins.detail.section` block extends. It does not install agent presets or
  any other dsh-web-ui package. See `dsh-web-ui/README.md`.

## 安装方式

未标注源码安装的，均使用 `dsh plugin --profile <profile> add <package>` 安装 npm 包，package 参数见列表；标注源码安装的，基于源码编译后以 link 模式引入。
npm 型 wrapper 不在仓库内保留插件源码检出，安装脚本就是当前 profile 与全新部署共同的权威安装目标。
安装目标写成 `<包名>@latest`，例如 `const PACKAGE_SPEC = 'dsh-pet@latest'` 或直接 `packageSpec: '@max-null/dsh-skill-mcp-center@latest'`：`installNpmPlugin` 在安装前向 pnpm 配置的 registry（读 npmrc，含 scope 条目）查询该包的 latest，再取**发布已满 24 小时窗口**的最新版本（窗口取 `DSH_PLUGIN_MIN_AGE_HOURS`，缺省 24；可用版本不高于 latest）安装，已装同一版本时跳过；窗口内的新发布不会被装进 profile，避免后续普通 pnpm 命令因 `minimumReleaseAge` 拒绝锁文件条目。窗口内没有可用版本时退回 latest。上游发布新版本、且过了窗口后，重跑 wrapper 或执行下一次构建即升级，仓库内不写版本号。
`plugins/harness/` 是例外：它安装的官方 `@deepseek-ai/dsh*` 包按当前 harness 版本固定精确 spec，随 harness 升级流程整批改写（见 `harness/README.md`）；包上带 `exempt` 的 wrapper 仍按精确版本解析并接受准入例外。
本仓库的更新面板（外壳与 desktop 插件两个入口）扫描这些脚本：精确版本行对比脚本 pin 与 registry 最新版本，`@latest` 行对比**当前 profile 已安装版本**与 registry 中**窗口内可安装的最新版本**；「更新」对精确版本行改写 pin 后重跑脚本，对 `@latest` 行直接重跑脚本，不需要改代码（行模型见 `docs/dsh-gui/update-check.md`）。

- [dshmarket](https://github.com/dsh-market/dsh-market) npm包（跟踪 `dshmarket@latest`；`@deepseek-ai/dsh-settings` peer 自 1.66.4 起纳入 0.2 线，属硬下限——更早的发布会被 0.2.3-alpha.3 的准入闸门拒绝，安装前置检查直接失败；1.70.0 起 peer 检查按 `includePrerelease` 接纳 prerelease 宿主线，1.73.x 沿用同一区间（`^0.2.1-alpha.3 || ^0.2.1-rc.1`））
- [DSH-better-sidebar](https://github.com/omdsh-dev/DSH-better-sidebar) npm包（跟踪 `dsh-better-sidebar@latest`；0.2.2 线的发布把 14 条 `@deepseek-ai/dsh-*` peer 定为 `^0.2.2-rc.1` 一类区间，与本工程 pinned 的 `dsh-v0.2.3-alpha.3` 匹配；host inject 为 `webServer / sessions / connection / tools`，不引用 0.2.1-alpha.1 起已删除的 `webRuntime`），右列交由 DSH 原生右侧栏承载、插件把各 tab 类型注册为原生 tab 并只保留底部工作台与 `ctx.betterSidebar` 服务；0.30.0 起侧聊模型切换走 `agent.model.select()`。install.mjs 先装本插件再装下方的 dsh-sidebar-qa
  - [dsh-sidebar-qa](https://github.com/chenruot/dsh-sidebar-qa) npm包（跟踪 `dsh-sidebar-qa@latest`；host 半用 Config + volatile、按 profile 条目 id 寻址，设置项可持久化；信任围栏读 `webStartup`，LAN/`--trusted-host` 访问 `/sidebarqa/api` 不再恒 403，client 半显示失败原因；manifest 的 `engines.dsh >=0.1.7-alpha.1` 覆盖 0.2.3-alpha.3；自 v1.0.0 起收敛为原生单后端，manifest 层不声明 `dsh-better-sidebar` peer）
- [dsh-deep-whale](https://github.com/Small-tailqwq/dsh-deep-whale) npm包（两套皮肤 maid-atelier、orca-link 与常驻 skin-manager 各自跟踪 `latest`；`@smalltailqwq/dsh-client-ui-skin-*` 三包按上游 INSTALL.md 顺序安装。皮肤的 peer 为 `@deepseek-ai/dsh >=0.2.2-rc.3 <0.2.3-0`，上界 `<0.2.3-0` 不接纳 pinned 的 `0.2.3-alpha.3`，上游尚无覆盖 0.2.3 线的发布，wrapper 因此给两个皮肤传 `exempt`、按精确版本接受风险，其 `skin.json` 记 `dshCompatibility`（仅「验证于」展示，不参与准入判定）；manager 的 `>=0.1.7-rc.1` 无上界，自行满足 `0.2.3-alpha.3` 的准入闸门，无需 `exempt`；wrapper 并清理旧 `@dsh-external/*` 占位 scope 的残留键）
- [dsh-web-ui](https://github.com/zhu1090093659/dsh-web-ui) 安装部分内容，见下方列表（三个包各自跟踪 `latest`）
  - [@linxin666/dsh-client-ui-web-ui-settings](https://www.npmjs.com/package/@linxin666/dsh-client-ui-web-ui-settings) npm包
  - [@linxin666/dsh-client-ui-skill-explorer](https://www.npmjs.com/package/@linxin666/dsh-client-ui-skill-explorer) npm包
  - [@linxin666/dsh-usage](https://www.npmjs.com/package/@linxin666/dsh-usage) npm包
    （模型能力 `@linxin666/dsh-client-ui-model-capabilities`、插件管理器 Tab
    `@linxin666/dsh-client-ui-plugin-manager`、会话归档管理
    `@linxin666/dsh-session-archive` 与任务板
    `@linxin666/dsh-client-ui-task-board` 本工程不安装；见
    `dsh-web-ui/README.md`）
- harness（dsh 工程官方插件组，平铺脚本见 [harness/README.md](harness/README.md)）：
  - Agent Teams（已内置）：`dsh-v0.2.3-alpha.3` 的 web-app bundle 内置 `ui-agent-team` 行（`@deepseek-ai/dsh-client-ui-agent-team`）；旧的 `@deepseek-ai/dsh-experimental-agent-team-profile` 已列入 harness 的 `RETIRED_BUNDLES`（`dsh-v0.2.2-rc.1` 时即如此），profile 里若还保留该条目，启动时会被跳过并打印告警，可直接删除；本 wrapper 既不安装它也不派生 preset。
  - Auto review（无本地包，官方可选 bundle）：`@deepseek-ai/dsh-experimental-auto-review` 随 dsh 安装提供并列入 harness 的 `OPTIONAL_BUNDLES`，由插件页「自动授权审查」开关写入 `dsh.profile.bundles`，本 wrapper 不安装它
  - Auto review 模型覆盖（in-tree 包）：`dsh-auto-review-model` 位于 `plugins/harness/auto-review-model/`，在 `llm/stream` waterfall 上把 `purpose: 'auto-review'` 的审查请求改派到配置的 provider/model；与「自动授权审查」开关独立，`enabled: false` 或未配置路由时不注册监听；客户端半在插件信息页提供开关与 provider/model 下拉，保存即时写入 profile 的 Cordis patch。依赖 harness 内部约定，升级后按包 README 的「Harness 升级检查清单」复核
  - Browser Use / Playwright MCP（无本地包）npm包 ×2：`@deepseek-ai/dsh-browser-use@0.2.3-alpha.3`（独占浏览器提供方注册服务）与 `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp@0.2.3-alpha.3`（逐 Session Chromium 工具）；两包均不声明 `dsh.bundle.patch`，按普通依赖安装并由 wrapper 显式挂载两行 insert（提供方行带 `config: mode launch/headless`，Chromium 路径安装时探测）。默认安装：`mode: launch` 下每个存活 Session 各持一份浏览器客户端
  - 侧栏对话（无本地包，官方实验插件）npm包：`@deepseek-ai/dsh-client-ui-sidechat@0.2.3-alpha.3`（注册 `/side` 命令、`sidechat` 资源提供者与右侧栏 tab；包声明 `dsh.bundle.patch`，由 bundle 层在 Web 各层之后插入 `ui-sidechat` 行，wrapper 不写手工 insert；默认 profile 不含它，靠本 wrapper 安装；从最后一个已完成回合分支，子对话记 `origin: 'side'`、左侧栏不列出）
  - Computer Use（官方可选 bundle，本仓库不安装本体；Windows 上由 `cua-windows.mjs` 构建 helper 并启用）：`@deepseek-ai/dsh-cua-bundle` 列入 harness 的 `OPTIONAL_BUNDLES`，由插件页「实验性插件 → 计算机使用」开关写入 profile 的 `dsh.profile.bundles`；它的 patch 挂载 `cua-provider-registry`（`@deepseek-ai/dsh-computer-use` 的独占注册服务）、`cua-windows` / `cua-macos` 平台提供方与 `ui-cua`（工具面 + `cuaAccess` 服务）。`ctx.computerUse` 独占，旧版 wrapper 的 `computer-use` / `computer-use-cua-driver-native` 两行必须移除，否则先注册的一方占位、cua 链报 `service "computerUse" has been registered`、客户端显示 `Service "cuaAccess" is unavailable`。Windows 的 npm 包不带 `dsh-cua-windows.exe`：`plugins/harness/cua-windows.mjs` 用 .NET 10 从子模块源码构建、把 `cua-windows` 行的 `config.helperPath` 指过去并启用 bundle；它同时是「官方发布二进制后删除本编译段」的检查点
- [dsh-pet](https://github.com/PC2005-cloud/dsh-pet) npm包（跟踪 `dsh-pet@latest`；9 条 `@deepseek-ai/dsh*` peer 为 `^0.2.0-rc.1`，覆盖 0.2.3-alpha.3 的准入闸门，无需精确版本例外；包内 `dsh.compatibility.dshReleases` 列表仅作「验证于」展示、不参与准入判定），默认安装：host 半 inject 为 `webServer / agentDefaultModel / credentials / llm / commands / connection`，`agentDefaultModel` 由 base bundle 提供，`connection` 供桌面模式的「打开 AI 设置」使用；client 半的本地 inject（`src/client/app.ts`）为 `slots / locale / connection / remote / remote.commands / commandUi`，其中 `commandUi`（官方 dsh-client-ui-commands 的「/」命令服务，随 web-app bundle 挂载）就绪后 `/pet` 选择框才注册；声明层 `dsh.client.inject` 只列 `@deepseek-ai/dsh-client-connection`（随 web-app bundle 挂载）；系统通知走 host 转发通道（host 半监听 `session/event` / `agent/error`，把帧落在 `/dsh-pet-7340/notify`，浏览器半每秒轮询该路由）。0.4.x 新增语音播报（`@andresaya/edge-tts`）、睡觉/说梦话、待办提醒、点击音效与系统托盘等，默认配置键由包内 `assets/config.jsonc` 提供；用户层配置为 `$DSH_HOME/dsh-pet/main-config.jsonc`（旧 `main-config.json` 仍被读取并迁移），安装后自动注入 `display:"web"` 屏蔽桌面 Electron 模式（见 [dsh-pet/README.md](dsh-pet/README.md)）
- [dsh-commandcode-provider](https://github.com/Mars-Sea/dsh-commandcode-provider) npm包（跟踪 `@mars-sea/dsh-commandcode-provider@latest`；`engines.dsh` 为析取区间 `>=0.2.1-rc.2 <0.2.2-0 || >=0.2.2-alpha.2 <0.2.3-0`，上界 `<0.2.3-0` 不接纳 pinned 的 `0.2.3-alpha.3`，上游尚无覆盖 0.2.3 线的发布，wrapper 因此为其 latest 解析出的精确版本传 `exempt`、按精确版本接受风险（例外按「精确包版本 + 精确运行时版本」生效）；准入闸门只按 `engines.dsh` 判定，其 `@deepseek-ai/dsh-*` peer 区间与之相同；`dsh.compatibility.dshReleases` 仅作「验证于」展示，不参与准入判定；注意 `engines.node >=24.9`，低于 harness 0.2.3-alpha.3 的 `^24.22.3 || >=26.13.1`；其 bundle 层插入 entry id `llm-commandcode`）
- [dsh-pause](https://github.com/better-er/dsh-pause) npm包（跟踪 `dsh-pause@latest`；「DSH·暂停」：host 半在 `agent/pre-step` waterfall 上卡出暂停点（每个 turn 的首次请求不停、不打断在途调用），browser 半经 `conversation.input.right` slot 在 composer 工具行渲染开关与放行控件，会话开关默认关闭（Config `defaultEnabled`）；另有键盘 Pause 键切换，以及模型空闲且输入为空时连按两次回车的「强制继续」（经 `agent.followup` 送一条内容为空的唤醒消息，不产生用户消息）；RPC 走插件向 webServer 自注册的 `/dsh-pause` 前缀路由。manifest 无 `engines.dsh`，六条 `@deepseek-ai/dsh*` peer 均为 `^0.2.0-rc.2`，覆盖 0.2.3-alpha.3 的准入闸门、无需例外（另有非 dsh 的 `@deepseek-ai/schemastery >=3.18.0` peer，不进准入闸门）；`engines.node` 声明 `>=26.3.1`，与 harness 的 `^24.22.3 || >=26.13.1` 不同，profile 未开 `engine-strict` 故只告警。包声明 `dsh.bundle.patch`，由 `dsh plugin add` reconcile 进 `dsh.profile.bundles` 并自挂载 entry `dsh-pause`）
- [dsh-skill-mcp-center](https://github.com/Max-Null/dsh-skill-mcp-center) npm包（跟踪 `@max-null/dsh-skill-mcp-center@latest`；仓库侧只有 wrapper 的 `install.mjs`，包以发布形态提供预构建 `dist/` 与 `client.js`，无构建步骤。host 半 inject 为 `loader` / `tools` 并从 `ctx.skills` 读取技能目录；client 半在设置页新增「Skill & MCP」分区，`dsh-better-sidebar` 存在时另在右侧栏提供 MCP 实时状态面板（可选 peer，本工程已安装）。manifest 无 `engines.dsh`，准入闸门按 `@deepseek-ai/dsh*` peer（`>=0.1.1-rc.1 <0.3.0`）放行 0.2.3-alpha.3；声明 `dsh.bundle.patch`，entry id `skill-mcp-center`）
- [ds-harness-remote](https://github.com/liguobao/ds-harness-remote) npm包（跟踪 `ds-harness-remote@latest`；DSH Remote：低延迟 P2P 端到端加密的远程访问插件，PC / 移动端 / Remote Web 可远程继续本机 Harness 会话与工作区，不开放公网监听端口、无需路由端口转发；host 半向官方 `tools` service 注册 `remote_*` 工具组（列出在线机器与工作区、读写 / 创建会话、收发消息、上下传文件），client 半在设置页提供 Remote 面板。开发基线为 `dsh-v0.2.2-rc.1`；manifest 无 `engines.dsh`，`@deepseek-ai/dsh*` peer 均为 `>=0.2.2-0 <0.2.3-0` 等多段区间，按 `includePrerelease` 覆盖 pinned 的 0.2.3-alpha.3、无需精确版本例外；声明 `dsh.bundle.patch`，由 `dsh plugin add` reconcile 进 `dsh.profile.bundles` 并自挂载 entry `ds-harness-remote`，bundle 层只插这一行、不含 dsh-TUI 条件行（上游注明「dsh-TUI 集成推迟到后续版本」，本版本只出 Desktop / Web Host 面），不写手工 insert；`@roamhq/wrtc` 是可选原生 WebRTC 依赖（安装失败按 optional 跳过）。与内建 `dsh-remote` 的本机后端 / Docker 连接方案相互独立，可同时安装）
- [dsh-you-should-know](https://github.com/lolipop-1x1/dsh-you-should-know) npm包（跟踪 `dsh-you-should-know@latest`；「You Should Know」任务提醒插件：host 半在主会话模型请求扩展点捕获完整请求快照，按步长后台用独立观察者模型（默认跟随主会话模型）判断值得理解的重要事实、方案取舍与背景知识，browser 半在输入框上方以可收起的浮层展示提醒，支持按需解释、标记已了解、带回主会话继续讨论与独立设置（语言 / 观察模型 / 步长 / 每轮上限）。manifest 无 `engines.dsh`，五条 `@deepseek-ai/dsh*` peer（`dsh-agent` / `dsh-client-connection` / `dsh-llm` / `dsh-session` / `dsh-storage-domain`）均为 `>=0.2.0-rc.2 <0.3.0-0`，按 `includePrerelease` 覆盖 pinned 的 0.2.3-alpha.3、无需精确版本例外；另有非 dsh 的 `@deepseek-ai/cordis ^4.0.4 || ^4.0.5-alpha.1` peer（闸门不评估，运行时 cordis 4.x 线满足 `^4.0.4`）；`engines.node >=22.19.0` 无碍；发布包含预构建 `dist/`、无本地构建步骤；声明 `dsh.bundle.patch`，由 `dsh plugin add` reconcile 进 `dsh.profile.bundles` 并自挂载 entry `dsh-you-should-know`，不写手工 insert）
- connection-compat（in-tree 包，无构建、零运行时依赖）：`plugins/connection-compat/dsh-connection-compat/` 把 `@deepseek-ai/dsh-client-connection` 移除的 `connection.requestRejection` 补回 `connection` 服务，供仍用该方法做自注册 HTTP/WS 路由信任围栏的第三方插件（`dsh-better-sidebar`、`dsh-pause`、`ds-harness-remote`、deep-whale 皮肤管理器）继续工作；实现是上游 `dsh-v0.2.2-rc.5` 的 `admit(request)` 委派，放行返回 `undefined`，拒绝返回 401、403 或 503。包不声明 `dsh.bundle.patch`，wrapper 用显式 `mount` 写 insert 行 `connection-compat`。harness 恢复该方法、或依赖方改用 `admit` 后移除。

- session-log-relay（in-tree 包，无构建、零运行时依赖）：`plugins/session-log-relay/dsh-session-log-relay/` 在会话使用非 DeepSeek 模型时补发会话日志。两个触发点：`agent/pre-step` 每 `everySteps`（默认 10）个可补发步骤、以及 `purpose: 'compaction'` 的 `llm/stream` 转发前，调用 `ctx.llm.stream` 向配置的 DeepSeek 路由发一次 `maxTokens: 1` 的请求，由 `dsh_session_log` 扩展字段随请求上传；provider 命中 `deepseek-official` 或 `deepseek-account` 的步骤跳过且不计步。包不声明 `dsh.bundle.patch`，wrapper 用显式 `mount` 写 insert 行 `session-log-relay`；配置在 profile `cordis.patch.yml` 该行的 `config:` 下，需要可用的 DeepSeek 凭据与已注册的补发路由。

## Current plugins

- `quick-assistant` — in-tree plugin at
  `quick-assistant/dsh-quick-assistant`: the global-shortcut overlay
  (回答此问题 / 文本翻译 / 内容总结 / 解释说明) with its settings section, and the
  native overlay host `dsh-quick-assistant[.exe]` built from `src-tauri`'s
  second binary. It calls `ctx.llm.stream` with `purpose: 'quick-assistant'`, so
  no session is recorded. Installation is desktop-only and differs by profile:
  the `desktop` profile (Electron desktop) mounts it like any other plugin,
  while the `web` profile only installs the dependency and writes the loader row
  to `<DSH_HOME>/gui/shell-overlays/quick-assistant.patch.yml`; the Tauri shell
  applies those overlay files with `--patch` when it spawns `dsh web`, so a
  plain browser page never loads it. See
  `quick-assistant/dsh-quick-assistant/README.md` and
  `docs/dsh-gui/shell-overlays.md`.
- `remote` — in-tree plugin at `remote/dsh-remote`: the local-backend and
  Docker connection modes for the web GUI (connection tabs, new-connection
  page, local `dsh web` backend spawn, Docker `exec` connect). SSH remote
  connections are provided by `desktop-tabs/dsh-desktop-tabs`' host half and
  shared by the Tauri shell and the desktop app; `dsh-remote` no longer owns an
  SSH transport or a credential store. It
  declares `dsh.bundle.patch` and mounts through its own bundle layer (no
  manual cordis insert). See `remote/dsh-remote/docs/`.
- `desktop-tabs` — in-tree plugin at `desktop-tabs/dsh-desktop-tabs`, installed
  into the `web` and `desktop` profiles. Its host half is the single SSH
  remote-connection backend: it owns `<DSH_HOME>/gui/desktop-tabs.json` and the
  `/desktop-tabs/api/*` routes (saved connections, `up`/`down`/`restart`,
  `~/.ssh/config` imports), starting or reusing a remote `dsh web` in a `dsh-gui`
  tmux session and forwarding its loopback port. It also carries the
  **remote-host tab**
  supervisor: one `remote` saved connection per ds-harness-remote host/workspace
  starts an isolated child `dsh web` under `<DSH_HOME>/gui/remote-tabs/…` (one
  owned client device, a generated `remote-tab` profile, `hostControl` off) and
  loads that child URL in a tab; `GET /desktop-tabs/api/remote-hosts` and
  `GET /desktop-tabs/api/remote-workspaces` feed the `+` panel's fourth group.
  Its browser half mounts the desktop-shell caption tab strip and is inert in an
  ordinary `dsh web` page; the Tauri shell copies the two shared
  connection-dialog modules (`src/client/ui/connection-list.js`,
  `connection-settings.js`) at build time and renders them in its own SSH
  dialog. It declares `dsh.bundle.patch` and mounts through its own bundle
  layer. See `desktop-tabs/dsh-desktop-tabs/README.md`.
- `remote-tab-boot` — in-tree child bootstrap at `remote-tab-boot/`, installed
  into the hosting profile and present in the generated child `remote-tab`
  profile's `node_modules` through the parent-profile junction. It is inert
  without `DSH_REMOTE_TAB_TARGET`; with a target it waits for
  `dshRemoteClient`, calls `openRemoteWorkspace(deviceId, path)` with a 60 s
  timeout, prints the `[remote-tab-boot] ready …` sentinel, and throws on
  failure. It declares `dsh.bundle.patch` and mounts through its own bundle
  layer. See `remote-tab-boot/dsh-remote-tab-boot/README.md`.
- `connection-compat` — in-tree plugin at
  `connection-compat/dsh-connection-compat`, installed into the `web` and
  `desktop` profiles. It restores `connection.requestRejection` on the
  `connection` service: the method is the delegation to `admit(request)` that
  `@deepseek-ai/dsh-client-connection` removed, and third-party plugins still
  call it as the trust fence of their self-registered HTTP and WebSocket routes
  (`dsh-better-sidebar`, `dsh-pause`, `ds-harness-remote`, the deep-whale skin
  manager). An admission that yields a peer returns `undefined` (allow);
  otherwise the admission's rejection status (401, 403 or 503) is returned,
  matching the runtime's own admission semantics. It injects both `connection`
  and `connection.authentication` because `admit` reads the authentication
  registry and Cordis checks that access against the caller's inject list. It
  declares no `dsh.bundle.patch`, so the wrapper writes an explicit mount insert
  row (`connection-compat`). Remove it once the harness restores the method or
  every dependent moves to `admit`. See
  `connection-compat/dsh-connection-compat/README.md`.
- `session-log-relay` — in-tree plugin at
  `session-log-relay/dsh-session-log-relay`, installed into the selected profile
  (`web` by default; the desktop build installs it into `desktop`). When a
  Session uses a non-DeepSeek model, the plugin keeps
  its canonical Session log uploadable: it relays the pending `dsh_session_log`
  extension field by issuing one `maxTokens: 1` `ctx.llm.stream` request on a
  configured DeepSeek route, either every `everySteps` (default 10) relayable
  steps on `agent/pre-step` or before a `purpose: 'compaction'` request is
  forwarded through the `llm/stream` waterfall. Steps whose provider is
  `deepseek-official` or `deepseek-account` are skipped and not counted. It
  declares no `dsh.bundle.patch`, so the wrapper writes an explicit mount insert
  row (`session-log-relay`); its `config:` block lives on that row. A DeepSeek
  credential and a registered relay route are required. See
  `session-log-relay/dsh-session-log-relay/README.md`.
- `better-sidebar` — npm wrapper whose `install.mjs` installs two upstream
  packages (`omdsh-dev/DSH-better-sidebar` and `ChenRuoT/dsh-sidebar-qa`) in
  order, each tracking its own registry `latest` — `dsh-better-sidebar` FIRST
  (14 条 peerDeps 为 `^0.2.2-rc.1` 一类 0.2 区间，与本工程 pinned harness 的
  0.2.3-alpha.3 匹配；host inject 为
  `webServer / sessions / connection / tools`，不引用 0.2.1-alpha.1 起已删除的
  `webRuntime`；侧聊模型切换走 `agent.model.select()`),
  then `dsh-sidebar-qa`
  (the same order ends up in `dsh.profile.bundles`;
  `dsh-sidebar-qa` dropped the better-sidebar peer in v1.0.0, so its position
  only preserves the existing layout. **当前最新版仍未适配**：`session.follow`
  没传 `activate: true`，0.2.2 起跟随冷会话不再自动激活 agent，见
  `install.mjs` 头部注释).
  - `DSH-better-sidebar` — service-first sidebar workbench (tab types on DSH's
    native right sidebar + its own bottom panel) with per-session explorer,
    CodeMirror editor and
    file-viewer registry (image/PDF/Markdown/HTML/code/binary), real
    terminal (xterm.js + node-pty, reconnect replay, optional `terminal_*`
    model tools — **off by default**), Git panel, embedded browser,
    background-job page, and the `ctx.betterSidebar` extension API. It
    declares `dsh.bundle.patch`, so `dsh plugin add` mounts it through its
    own bundle layer (no manual cordis insert). It is the successor to the
    former `terminal` / `file-explorer` wrappers, now removed from this
    repository. See the upstream repository.
  - `dsh-sidebar-qa` — select conversation text → right-panel follow-up
    question → a dedicated same-workspace session (`❓追问·<主题>`) that never
    interrupts the main conversation. Since v1.0.0 it is a native-only sidebar
    port that no longer declares `dsh-better-sidebar` as a peer (it resolves the
    host icon set by name after DSH 0.1.7 renamed it) and declares
    `dsh.bundle.patch`, so it mounts through its own bundle layer. 1.2.0 makes
    its settings persist (Config + volatile, addressed by the profile entry
    id); 1.2.1 moves the trust fence from the removed `webRuntime` to
    `webStartup`, fixing the LAN/`--trusted-host` 403 on `/sidebarqa/api`. See
    the upstream repository.
- `plugin-market` — npm wrapper for the visual plugin market (browse/search and
  one-click install of community plugins), installing `dshmarket` at its
  registry `latest` (per the 安装方式 section). The version is a hard floor on
  admission: 1.66.4 admitted the 0.2 line and 1.65.3's
  `@deepseek-ai/dsh-settings` peer range is rejected by 0.2.3-alpha.3's admission
  gate, which fails the install preflight; 1.70.x admits prerelease host lines
  in the market's own peer check. `install.mjs` is the wrapper's only file. The
  package declares `dsh.bundle.patch`, so `dsh plugin add` mounts it through its
  own bundle layer. See the upstream repository.
- `commandcode-provider` — npm wrapper installing
  `@mars-sea/dsh-commandcode-provider` at its registry `latest`. Its
  `engines.dsh` is the disjunction
  `>=0.2.1-rc.2 <0.2.2-0 || >=0.2.2-alpha.2 <0.2.3-0`, whose `<0.2.3-0` upper
  bound excludes the pinned 0.2.3-alpha.3 runtime; its `@deepseek-ai/dsh-*`
  peers carry the same disjunction. No upstream release covers the 0.2.3 line
  yet, so the wrapper passes `exempt` for the resolved exact version and accepts
  that
  version's risk until upstream widens the ranges (the exemption is keyed by
  exact package and runtime versions; see the exception section above). Its
  `dsh.compatibility.dshReleases` is display-only and not part of admission. Its
  `engines.node` is `>=24.9`, below the harness's `^24.22.3 || >=26.13.1`. The
  package declares `dsh.bundle.patch`, so it mounts through its own bundle
  layer (entry id `llm-commandcode`). See its `README.md`.
- `ai-update` — in-tree plugin at `ai-update/dsh-ai-update`: browser-half
  bridge behind the update dialog's AI update buttons. The desktop shell
  posts a `dsh-gui:ai-update` message into the embedded page, and the plugin
  returns to the new-session home, selects the dsh-gui workspace there, and
  prefills the update prompt (it never creates a session directly and never
  picks a preset). It declares `dsh.bundle.patch` and mounts through its own
  bundle layer (no manual cordis insert). See
  `ai-update/dsh-ai-update/docs/`.
- `opencode-session` — in-tree plugin at
  `opencode-session/dsh-opencode-session`: host-only plugin that injects the
  OpenCode per-conversation `x-opencode-session` header on LLM requests the
  loop does not stamp (auto-review and other hand-built auxiliary calls),
  clearing the opencode-go `400 MissingSessionID` rejection. The injected id is
  the initiating DSH session id — the same value the loop stamps — per the
  OpenCode "stable id per conversation" routing/prompt-cache contract. It
  declares `dsh.bundle.patch` and mounts through its own bundle layer (no
  manual cordis insert). Config: `providers`, `sessionIdMode`, and
  `fallbackSessionId`. See
  `opencode-session/dsh-opencode-session/README.md`.
- `deep-whale` — npm wrapper installing the published trio in upstream
  order (per the upstream INSTALL.md, which makes the npm packages the regular
  install path and scopes the bundled `dsh-skin-install` skill to legacy
  migration, local development builds, specified-commit testing and diagnosis):
  the persistent skin manager
  `@smalltailqwq/dsh-client-ui-skin-deep-whale-manager` plus the two
  mutually exclusive skins `maid-atelier` and `orca-link`
  (`@smalltailqwq/dsh-client-ui-skin-maid-atelier` /
  `@smalltailqwq/dsh-client-ui-skin-orca-link`, each MIT for its code and
  CC BY-NC-SA 4.0 for its artwork), each tracking its own registry `latest`.
  The skins
  carry the peer `@deepseek-ai/dsh >=0.2.2-rc.3 <0.2.3-0`, whose `<0.2.3-0`
  upper bound excludes the pinned `0.2.3-alpha.3`; no upstream release covers
  the 0.2.3 line yet, so the wrapper passes `exempt` for both skins and accepts
  their exact versions' risk until upstream widens the range (keyed by exact
  package and runtime versions). The skins record `dshCompatibility` in
  `skin.json` (a display-only "validated against" label the manager UI shows;
  the admission gate reads the package peers). The manager's unbounded
  `>=0.1.7-rc.1` peer admits the pinned runtime and needs no exemption. Every
  tarball ships its prebuilt `lib/` and its own `cordis.patch.yml`, so nothing
  is compiled or linked locally and each mounts through its own bundle layer
  (entry ids `ui-skin-deep-whale-manager`,
  `ui-skin-maid-atelier`, `ui-skin-orca-link`).
  Skin mutual exclusion is the manager's own job: on the first restart it detects
  "two skins enabled at once" and falls back to the official default, after which
  a skin is chosen in `设置 → 皮肤管理`; the wrapper pre-stages nothing. The
  wrapper also migrates installs made from GitHub before upstream 0.1.3, whose
  `@dsh-external/*` placeholder keys would otherwise leave two identities for the
  same skins. Current upstream tracks the native conversation geometry itself
  (`--maid-conversation-*`), so the palace backdrop and whale-girl art shrink
  out of any right/bottom panels generically. `install.mjs` is the wrapper's only
  file. See the upstream repository and the per-skin package READMEs.
- `dsh-web-ui` — npm wrapper installing three plugin packages of the
  distribution repo, each at its own registry `latest` (per the
  安装方式 section above): the `dsh-web-ui-settings` compatibility bundle
  (`@linxin666/dsh-client-ui-web-ui-settings`, ordered first),
  `dsh-skill-explorer` (`@linxin666/dsh-client-ui-skill-explorer`) and
  `dsh-usage` (`@linxin666/dsh-usage`) — each mounts through its own
  `dsh.bundle.patch` layer. Model capabilities
  (`@linxin666/dsh-client-ui-model-capabilities`), the plugin-manager tab
  (`@linxin666/dsh-client-ui-plugin-manager`), the task board
  (`@linxin666/dsh-client-ui-task-board`) and the session-archive manager
  (`@linxin666/dsh-session-archive`) are not installed. It does not
  install agent presets or any other dsh-web-ui package. See
  `dsh-web-ui/README.md`.
- `dsh-pet` — npm wrapper installing `dsh-pet` from npm at its registry
  `latest`: a floating
  desktop pet whose host half runs inside
  DSH and whose optional desktop mode spawns per-pet transparent Electron
  windows. Its nine `@deepseek-ai/dsh*` peers are `^0.2.0-rc.1`, so
  0.2.3-alpha.3's admission
  gate admits it and no exact-version exemption is granted (its
  `dsh.compatibility.dshReleases` lists `0.2.2-rc.1` and older as validated but is
  display-only, not part of admission); the wrapper then
  injects a user-layer default pet with `display:"web"` into
  `$DSH_HOME/dsh-pet/main-config.jsonc` (or the legacy `main-config.json` when
  that is the file on disk, unless a `display` is already
  configured) — so no pet resolves to `desktop`/`both` and no Electron helper
  process is launched or downloaded. It installs by default: the host half's
  injection is `webServer / agentDefaultModel / credentials / llm / commands /
  connection` (`agentDefaultModel` comes from the base bundle; `connection`
  backs the desktop-mode "open AI settings" action), the client half's own
  inject adds `commandUi` — the `/` command service `dsh-client-ui-commands`
  mounts with the web-app bundle, so the `/pet` selector registers — and
  system notifications are relayed through the host
  (`session/event` / `agent/error` consumed by the host half, polled by the
  browser half over `/dsh-pet-7340/notify`). 0.4.x adds voice playback
  (`@andresaya/edge-tts`), sleep / dream talk, todo reminders, a click sound and
  a tray option, whose default keys ship in the package's
  `assets/config.jsonc`. See `dsh-pet/README.md`.
- `skill-mcp-center` — npm-only wrapper installing
  `@max-null/dsh-skill-mcp-center` at its registry `latest` (`install.mjs` is
  the wrapper's only file). The
  plugin adds a "Skill & MCP" settings section for browsing, enabling and
  deleting skills and for adding, editing, enabling and removing `mcp-client`
  servers (hot-applied through `ctx.loader`), plus an MCP live-status sidebar
  tab when `dsh-better-sidebar` is installed (optional peer, mounted here). Its
  host half injects `loader` and `tools` and reads the skill catalog from
  `ctx.skills`. The package declares `dsh.bundle.patch`, so `dsh plugin add`
  reconciles it into `dsh.profile.bundles` and it mounts through its own bundle
  layer (entry id `skill-mcp-center`). No `engines.dsh` is declared; the
  admission gate evaluates its `@deepseek-ai/dsh*` peers
  (`>=0.1.1-rc.1 <0.3.0`), which admit the pinned 0.2.3-alpha.3 runtime without
  an exemption. See the upstream `README.md`.
- `dsh-pause` — npm-only wrapper installing `dsh-pause` at its registry
  `latest` (`install.mjs` is the wrapper's only script). The plugin gates the agent
  right before the next model request of a tool round (the host half waits on
  the `agent/pre-step` waterfall; a turn's first request, step 1, is never
  paused and no in-flight call is interrupted) so the composer stays usable; a
  bare Enter in the main input or the pause control releases it, and a
  non-empty draft is carried along as a steering message. It provides the
  keyboard Pause-key toggle and a "force continue" gesture — with the agent
  idle and the input empty, pressing Enter twice sends an empty
  `runtime-context` wake-up message through `agent.followup` without recording
  a user message. The browser half
  renders the switch and control through the `conversation.input.right` slot,
  and the host half registers its `/dsh-pause` route on `webServer` (reusing
  the `connection` trust check) rather than the removed
  `connection.rpc.handle` API. Per-session switches default off (Config
  `defaultEnabled: false`). Its six `@deepseek-ai/dsh*` peers are
  `^0.2.0-rc.2`, which admit 0.2.3-alpha.3 without an exact-version exemption
  (a non-dsh `@deepseek-ai/schemastery >=3.18.0` peer is also declared, which
  the admission gate does not evaluate).
  `engines.node` is declared `>=26.3.1` (the harness's own range is
  `^24.22.3 || >=26.13.1`), but the profile runs pnpm without `engine-strict`
  and the prebuilt `lib/` uses no Node-26-only API. `dsh.client.inject` still
  names `@deepseek-ai/dsh-client-runtime`, which 0.2.2-rc.1 no longer ships —
  those are informational package edges (preflight/HMR), skipped when absent,
  so activation is unaffected. The package declares `dsh.bundle.patch`, so
  `dsh plugin add` reconciles it into `dsh.profile.bundles` and it mounts
  through its own bundle layer (entry id `dsh-pause`). See
  `dsh-pause/README.md`.
- `dsh-you-should-know` — npm-only wrapper installing `dsh-you-should-know` at
  its registry `latest` (`install.mjs` is the wrapper's only script). The plugin
  observes the running session's model requests in the background and surfaces
  important facts, trade-offs and background knowledge as a collapsible floating
  panel above the input; reminders support on-demand explanations, marking a
  topic as understood, continuing the discussion in the main session, and
  independent settings (language, observer model, check step, per-turn cap).
  Its host half captures the full request snapshot at the session's model-request
  extension point and runs a background observer (defaulting to the main session
  model) on a configured step, while the browser half mounts the floating panel.
  No `engines.dsh` is declared; its five `@deepseek-ai/dsh*` peers
  (`dsh-agent`, `dsh-client-connection`, `dsh-llm`, `dsh-session`,
  `dsh-storage-domain`, all `>=0.2.0-rc.2 <0.3.0-0`) admit the pinned
  0.2.3-alpha.3 runtime under `includePrerelease` without an exemption, and its
  non-dsh `@deepseek-ai/cordis ^4.0.4 || ^4.0.5-alpha.1` peer is not part of the
  gate (the runtime's 4.x cordis satisfies `^4.0.4`), so no `exempt` is passed.
  The package declares `dsh.bundle.patch` and mounts through its own bundle
  layer (entry id `dsh-you-should-know`). See `dsh-you-should-know/README.md`
  and the upstream repository.
- `ds-harness-remote` — npm-only wrapper installing `ds-harness-remote` at
  its registry `latest` (`install.mjs` is the wrapper's only file). DSH Remote continues
  the running Harness from another device over a low-latency, end-to-end
  encrypted P2P connection: the settings page hosts the Remote panel, and the
  host half registers the `remote_*` tool group (list online hosts and their
  workspaces, read/create/message sessions, upload/download files) when the
  official `tools` service is present. No public listener is opened and no
  router port forwarding is needed. Its development baseline is
  `dsh-v0.2.2-rc.1`. The package declares `dsh.bundle.patch`,
  so `dsh plugin add` reconciles it into `dsh.profile.bundles` and it mounts
  through its own bundle layer: entry `ds-harness-remote` only, with no
  `ds-harness-remote-tui` conditional row (upstream defers dsh-TUI integration
  to a later release; the published package ships the Desktop / Web Host
  surface only).
  No `engines.dsh` is declared; its `@deepseek-ai/dsh*` peers
  (`>=0.2.2-0 <0.2.3-0`) admit the pinned 0.2.3-alpha.3 runtime under
  `includePrerelease` without an exemption. `@roamhq/wrtc` is an optional
  native WebRTC dependency (pnpm skips it when unavailable). Independent of
  the in-repo `dsh-remote` local-backend/Docker mode; both can be
  installed. See the upstream repository and https://dsh.r2049.cn/app.
- `harness` — a single flat wrapper at `harness/` that owns the plugins it
  installs: `install.mjs` only loads the sibling installers
  `browser-use.mjs` and `auto-review-model.mjs`. Installers
  stay flat in that directory; `skills/` (WSL skill templates) and
  `auto-review-model/` (an in-tree override package of this repository) are its
  only subdirectories. Auto review itself is not installed here:
  `@deepseek-ai/dsh-experimental-auto-review` is a dsh runtime dependency listed
  in the harness's `OPTIONAL_BUNDLES`, and the plugin page (插件 → 自动授权审查)
  switches it into `dsh.profile.bundles`. Agent Teams is built into the
  `dsh-web-app` bundle (`ui-agent-team` row); its old
  `@deepseek-ai/dsh-experimental-agent-team-profile` bundle is retired (a profile
  that still lists it skips it with a warning). The wrapper derives no preset
  declaration from either.
  See `harness/README.md`.
  - `auto-review-model` — `harness/auto-review-model.mjs` installs the in-tree
    package `harness/auto-review-model/` as a `link:` dependency. Its Host half
    is plain ESM over a schemastery `Config` peer and declares
    `dsh.bundle.patch`, so it mounts through its own bundle layer (entry
    `auto-review-model`) with no manual insert. It prepends a `llm/stream`
    listener that redirects requests tagged `purpose: 'auto-review'` to the
    configured provider/model; with `enabled: false` or no route it registers
    nothing and the reviewer keeps the agent's own model. Its browser half
    (`src/client/`, built to `lib/client.js`) contributes the
    `plugins.bundle.config` card on the package's detail page: a switch plus
    provider/model pickers that save straight into the profile patch. It neither
    enables Auto review nor changes the review policy, and it depends on harness
    internals — re-check the package README's Harness upgrade checklist after an
    upgrade. See `harness/README.md`.
  - `browser-use` — `harness/browser-use.mjs` installs the Playwright MCP
    browser provider from npm as two plain (non-bundle) packages:
    `@deepseek-ai/dsh-browser-use@0.2.3-alpha.3` (the exclusive browser-use
    provider registration service, `ctx.browserUse`) and
    `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp@0.2.3-alpha.3`
    (per-Session Chromium tools via `@playwright/mcp`, surfaced as
    `mcp__playwright-mcp__<tool>`). Neither declares `dsh.bundle.patch`, so the
    wrapper mounts both plain packages by hand: two
    `cordis.patch.yml` insert rows (id `browser-use` /
    `browser-use-playwright-mcp`), the provider row carrying a `config:` block
    (`mode: launch`, `headless: true`, and a system Chromium `executablePath`
    resolved at install time — override with `DSH_BROWSER_EXECUTABLE`).
    Installed by default: `mode: launch` gives every live
    Session its own browser client, and the profile resolves a single
    `@deepseek-ai/dsh-scope` instance (the duplicate-instance failure upstream
    issue #4573 describes). See `harness/README.md`.
  - `computer-use` — no wrapper installs it any more. Computer Use ships as
    the optional bundle `@deepseek-ai/dsh-cua-bundle` (listed in the harness's
    `OPTIONAL_BUNDLES`); the plugin page's "Computer Use" switch writes it into
    the profile's `dsh.profile.bundles`, and its patch mounts
    `cua-provider-registry` (the exclusive `@deepseek-ai/dsh-computer-use`
    registration service), the `cua-windows` / `cua-macos` platform providers,
    and `ui-cua` (`@deepseek-ai/dsh-cua`, the tools plus the `cuaAccess`
    service). `ctx.computerUse` admits one provider, so the old wrapper rows
    (`computer-use` / `computer-use-cua-driver-native`) must be removed: when
    both are present one side wins and the cua chain reports
    `service "computerUse" has been registered`, which the client shows as
    `Service "cuaAccess" is unavailable`. On Windows the `cua-windows` row needs
    `config.helperPath`, an absolute path to a built `dsh-cua-windows.exe`: the
    npm package ships no native helper, only a source checkout does (built with
    the .NET 10 SDK). `harness/cua-windows.mjs` builds that helper from the
    pinned submodule, writes the `helperPath` override and turns the bundle on
    for the profile; it also re-checks whether the published package has started
    shipping the binary and asks for this build step to be removed when it has.
    See `harness/README.md`.
