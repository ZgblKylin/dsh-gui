# plugins/

Local DeepSeek Harness plugin wrappers, in the same preset-style layout as
`presets/`: every first-level directory is a **plugin wrapper** that owns an
`install.mjs`. A wrapper installs either published npm packages, each tracking
its registry `latest` at install time (`plugins/harness/` keeps exact
harness-version pins instead), or an in-tree package directory it also owns.
A wrapper may install several npm packages in one script (`deep-whale` three,
`dsh-web-ui` three). The `harness` wrapper owns the official
dsh-family plugins it installs as one flat group: `browser-use.mjs` installs the
Playwright MCP browser provider (the exclusive `dsh-browser-use` registration
service + the experimental provider — see `harness/README.md`), and
`sidechat.mjs` installs the experimental `/side` side-conversation client
plugin. Computer Use is not installed by any wrapper here: since `dsh-v0.3.0-rc.2` it is a
built-in plugin shipped by the `@deepseek-ai/dsh-web-app` bundle (`cua.patch.yml`),
toggled by the `ui-cua.enabled` setting in the plugin page (default `true` since
`dsh-v0.4.1-alpha.1`); on Windows, `cua-windows.mjs` only retires the old
`@deepseek-ai/dsh-cua-bundle` selection and removes the `cua-windows`
`helperPath` override this repository wrote while the published provider
package shipped no native helper — it no longer writes `ui-cua.enabled`, and
existing profile overrides stay as configured.
`cua-legacy.mjs` retires the pre-`dsh-v0.3.0-rc.2` Computer Use wrapper install
on every platform: it removes the old `computer-use` /
`computer-use-cua-driver-native` insert rows and the two old direct
dependencies (`@deepseek-ai/dsh-computer-use`,
`@deepseek-ai/dsh-experimental-computer-use-cua-driver-native`) through
`dsh plugin remove`, so pnpm prunes the hoisted `0.2.2-alpha.2` packages that
would otherwise shadow the runtime's `dsh-mcp-client` and break session
creation.
`auto-review-legacy.mjs` retires this repository's former in-tree
`dsh-auto-review-model` override from older profiles: it removes the stale
profile patch override, then removes the dependency through `dsh plugin remove`
so the bundle selection, link and lockfile entry go away too. Since
`dsh-v0.4.0-alpha.1` Auto review selects its reviewer through the built-in
`auxiliary-model-auto-review` preference. The Auto review bundle the plugin page
switches on is a runtime dependency of the dsh installation and is not installed by any wrapper here;
Agent Teams ships inside the `dsh-web-app` bundle (its old optional bundle is
retired).

```
plugins/
├─ harness/
│  ├─ install.mjs        # entry: loads each plugins/harness/*.mjs installer in order
│  ├─ browser-use.mjs    # Browser Use: exclus. service + Playwright MCP provider
│  ├─ sidechat.mjs      # Side conversations: /side forks into the right Sidebar
│  ├─ cua-legacy.mjs    # retire pre-rc.2 Computer Use wrapper packages and insert rows
│  ├─ auto-review-legacy.mjs # retire the former dsh-auto-review-model plugin install
│  ├─ cua-windows.mjs    # Computer Use (Windows): retire old cua-bundle/helperPath (ui-cua default true)
│  └─ skills/            # WSL skill templates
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
(`cua-legacy.mjs`, `auto-review-legacy.mjs`, `browser-use.mjs`,
`cua-windows.mjs`, `sidechat.mjs`), each of which also runs standalone.
Installers stay flat in that directory; `skills/` (WSL skill templates) is its
only subdirectory. Plugin
wrappers delegate the shared pipeline to `scripts/plugin-install.mjs` and
only own their id, package directory, and optional mount entry:

Before any wrapper runs, the build asks the running dsh installation's own
compatibility evaluator which installed direct dependencies the running release
rejects, and logs each package with the requirement that failed. It never
removes them: a declared range that predates the running release does not prove
the plugin cannot load, and a package no wrapper owns has no later step to
reinstall it. The profile keeps the package, startup disables and reports the
rows the running release refuses, and the operator either upgrades the plugin
or grants the exact version with `dsh plugin allow-version`. The desktop build
runs the same scan for the desktop profile before its plugin step, using the
freshly built source tree as the evaluator.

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
forward. On the pinned `dsh-v0.4.1-alpha.1` runtime three wrappers pass `exempt`:
`deep-whale` (both skins' current 0.4.0-rc.1 release declares the dsh peer
`>=0.4.0-rc.1 <0.4.1-0`, whose `<0.4.1-0` upper bound excludes `0.4.1-alpha.1`;
the manager's `>=0.2.3-alpha.2` peer has no upper bound and is admitted),
`dsh-you-should-know` (five `>=0.2.0-rc.2 <0.3.0-0` peers on 0.1.0), and
`skill-mcp-center` (`@deepseek-ai/dsh*` peers
`>=0.1.1-rc.1 <0.3.0 || >=0.3.0-rc.2 <0.4.0-0 || >=0.4.0-alpha.1 <0.4.1-0` on
the selected and latest 0.8.5, whose `<0.4.1-0` upper bound still excludes
`0.4.1-alpha.1`). Their exact versions are accepted until upstream publishes a
compatible release or widens the ranges. No other wrapper passes `exempt`:
`dsh-pause` 0.1.12 (selected and latest; six `^0.4.0-rc.1` peers), `dshmarket`
(selected 1.89.1, latest 1.89.3; `engines.dsh >=0.1.0-rc.7`), `dsh-opencode-go`
(selected 0.7.15, latest 0.7.16; `engines.dsh` includes
`>=0.4.0-alpha.1 <0.5.0-0`), `dsh-pet` (selected 0.4.14, latest 0.4.15;
unbounded `>=0.2.0-rc.1` peers), `ds-harness-remote` 0.6.13, the three
`@linxin666` packages (selected 0.4.41, latest 0.4.44;
`engines.dsh >=0.4.0-rc.2` and `@deepseek-ai/dsh >=0.4.0-rc.1`) and the official
provider / sidechat family pinned to `0.4.1-alpha.1` are admitted by their own
declared ranges. A plugin whose newest release drops that admission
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
`headless: true` / `executablePath`). Computer Use is mounted by the built-in
`cua.patch.yml` of `@deepseek-ai/dsh-web-app`, not through a wrapper here.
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
  harness (dsh-v0.4.1-alpha.1) inserts its own `ui-plugin-manager` loader entry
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

- [dshmarket](https://github.com/dsh-market/dsh-market) npm包（跟踪 `dshmarket@latest`；窗口选中的 1.89.1 与 registry latest 1.89.3 均以 `engines.dsh >=0.1.0-rc.7` 接纳 pinned 的 `0.4.1-alpha.1`；1.89.1 的 `@deepseek-ai/dsh-settings` peer 析取也包含 `^0.4.0-alpha.1`，因此无需 `exempt`；1.70.0 起 peer 检查按 `includePrerelease` 执行）
- [dsh-deep-whale](https://github.com/Small-tailqwq/dsh-deep-whale) npm包（两套皮肤 maid-atelier、orca-link 与常驻 skin-manager 各自跟踪 `latest`；`@smalltailqwq/dsh-client-ui-skin-*` 三包按上游 INSTALL.md 顺序安装。当前窗口选中的两套皮肤与 manager 均为 0.4.0-rc.1（registry latest 同版）；皮肤 peer `@deepseek-ai/dsh >=0.4.0-rc.1 <0.4.1-0`，上界 `<0.4.1-0` 不接纳 pinned 的 `0.4.1-alpha.1`，两套皮肤传 `exempt` 按精确版本接受风险、待上游发布兼容版本；manager 的 `>=0.2.3-alpha.2` 无上界，由自身声明接纳 `0.4.1-alpha.1`、无需 `exempt`。其 `skin.json` 记 `dshCompatibility`（仅「验证于」展示，不参与准入判定）；wrapper 并清理旧 `@dsh-external/*` 占位 scope 的残留键）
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
  - Agent Teams（已内置）：`dsh-v0.3.0-rc.2` 的 web-app bundle 内置 `ui-agent-team` 行（`@deepseek-ai/dsh-client-ui-agent-team`）；旧的 `@deepseek-ai/dsh-experimental-agent-team-profile` 已列入 harness 的 `RETIRED_BUNDLES`（`dsh-v0.2.2-rc.1` 时即如此），profile 里若还保留该条目，启动时会被跳过并打印告警，可直接删除；本 wrapper 既不安装它也不派生 preset。
  - Auto review（无本地包，官方可选 bundle）：`@deepseek-ai/dsh-experimental-auto-review` 随 dsh 安装提供并列入 harness 的 `OPTIONAL_BUNDLES`，由插件页「自动权限模式」（英文 Auto permission mode）开关写入 `dsh.profile.bundles`，本 wrapper 不安装它；审查按整条模型回复合并判断全部工具调用（`run_code` 连同程序作为一个调用），默认 `auto-review` 行 `safeCalls: true` 只让安全调用的回复跳过审查；自 `0.4.0-alpha.1` 起审查模型由官方 `auxiliary-model-auto-review` 偏好选择（`config.model` 默认 `primary`，可设 `auxiliary` 或 `{ provider, model }`，`config.reasoningEffort` 覆盖推理等级），原先的自研 `dsh-auto-review-model` 已删除，旧 profile 残留由 `auto-review-legacy.mjs` 自动清理
  - Browser Use / Playwright MCP（无本地包）npm包 ×2：`@deepseek-ai/dsh-browser-use@0.4.1-alpha.1`（独占浏览器提供方注册服务）与 `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp@0.4.1-alpha.1`（逐 Session Chromium 工具）；两包均不声明 `dsh.bundle.patch`，按普通依赖安装并由 wrapper 显式挂载两行 insert（提供方行带 `config: mode launch/headless`，Chromium 路径安装时探测）。默认安装：`mode: launch` 下每个存活 Session 各持一份浏览器客户端
  - 侧栏对话（无本地包，官方实验插件）npm包：`@deepseek-ai/dsh-client-ui-sidechat@0.4.1-alpha.1`（注册 `/side` 命令、`sidechat` 资源提供者与右侧栏 tab；自 `0.2.3-alpha.4` 起 Host 半不再是惰性条目：分叉由 `sidechat.fork` Remote 完成，`sideConversations` 投影与来源会话的 `plugin:client-ui-sidechat/forked` 记录让来源会话面板列出侧栏对话；该包包含右侧栏开始页入口卡片、消息选区悬浮胶囊的「侧边对话」操作、`sidechat.new` 快捷键与 `sidechat.archiveUnused` 静默归档，bundle patch 与 `ui-sidechat` 行未变；包声明 `dsh.bundle.patch`，由 bundle 层在 Web 各层之后插入 `ui-sidechat` 行，wrapper 不写手工 insert；默认 profile 不含它，靠本 wrapper 安装；从最后一个已完成回合分支，子对话记 `origin: 'side'`、左侧栏不列出）
  - Computer Use（内置插件，本仓库不安装本体；Windows 上 `cua-windows.mjs` 只迁移与清理）：自 `0.3.0-rc.2` 起 `@deepseek-ai/dsh-cua-bundle` 退役，相关行随 `@deepseek-ai/dsh-web-app` bundle 的 `cua.patch.yml` 提供：`ui-cua`（`@deepseek-ai/dsh-cua`，工具面 + `cuaAccess` 服务）、分组 `cua-runtime`（`@deepseek-ai/dsh-cua/runtime-group`）下的 `cua-provider-registry`（`@deepseek-ai/dsh-computer-use` 的独占注册服务）、`cua-windows` / `cua-macos` 平台提供方、`frame-forwarding`、`app-cast`、`cua-animations`，全部经 `cuaEnabled` 能力门控。开关是 profile `cordis.patch.yml` 顶层 `ui-cua` 覆盖行的 `config.enabled`（插件页「内置插件配置 → 自动电脑操作」，自 `0.4.1-alpha.1` 起上游默认 `true`）；`cua-windows.mjs` 不再写入或改写 `enabled`（保留已有 profile 配置），只清掉旧 profile 里已退役的 `@deepseek-ai/dsh-cua-bundle` 选择、移除更早版本写进 `cua-windows` 行的 `config.helperPath`。`ctx.computerUse` 独占，旧版 wrapper 的 `computer-use` / `computer-use-cua-driver-native` 两行必须移除，否则先注册的一方占位、cua 链报 `service "computerUse" has been registered`、客户端显示 `Service "cuaAccess" is unavailable`。rc.2 之前的旧 profile 由 `cua-legacy.mjs` 在下次安装/构建时自动清理：删除两段手工 insert，并通过 `dsh plugin remove` 移除 `@deepseek-ai/dsh-computer-use` 与 `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native` 两个直接依赖（pnpm 会一并清掉被提升的旧包与 lockfile 条目）。旧依赖不清理的后果不止服务冲突：`0.2.2-alpha.2` 旧原生 provider 会把 `@deepseek-ai/dsh-mcp-client@0.2.2-alpha.2` 提升到 profile 顶层，盖住运行时的 `0.3.0-rc.2` 副本，新建会话会报 `McpClient.McpClientHost is not a constructor`。Windows 的 npm 包与 desktop 打包产物仍自带 `native/bin/win-<arch>/dsh-cua-windows.exe`，provider 按自身包根目录解析它
- [dsh-pet](https://github.com/PC2005-cloud/dsh-pet) npm包（跟踪 `dsh-pet@latest`；当前窗口选中的 0.4.14（registry latest 0.4.15 仍在 24 小时窗口内）的 8 条 `@deepseek-ai/dsh*` peer 都是无上界的 `>=0.2.0-rc.1`，接纳 pinned 的 `0.4.1-alpha.1`，无需 `exempt`；包内 `dsh.compatibility.dshReleases` 列表仅作「验证于」展示、不参与准入判定），默认安装：host 半 inject 为 `webServer / agentDefaultModel / credentials / llm / commands / connection`，`agentDefaultModel` 由 base bundle 提供，`connection` 供桌面模式的「打开 AI 设置」使用；client 半的本地 inject（`src/client/app.ts`）为 `slots / locale / connection / remote / remote.commands / commandUi`，其中 `commandUi`（官方 dsh-client-ui-commands 的「/」命令服务，随 web-app bundle 挂载）就绪后 `/pet` 选择框才注册；声明层 `dsh.client.inject` 只列 `@deepseek-ai/dsh-client-connection`（随 web-app bundle 挂载）；系统通知走 host 转发通道（host 半监听 `session/event` / `agent/error`，把帧落在 `/dsh-pet-7340/notify`，浏览器半每秒轮询该路由）。0.4.x 新增语音播报（`@andresaya/edge-tts`）、睡觉/说梦话、待办提醒、点击音效与系统托盘等，默认配置键由包内 `assets/config.jsonc` 提供；用户层配置为 `$DSH_HOME/dsh-pet/main-config.jsonc`（旧 `main-config.json` 仍被读取并迁移），安装后自动注入 `display:"web"` 屏蔽桌面 Electron 模式（见 [dsh-pet/README.md](dsh-pet/README.md)）
- [dsh-pause](https://github.com/better-er/dsh-pause) npm包（跟踪 `dsh-pause@latest`；「DSH·暂停」：host 半在 `agent/pre-step` waterfall 上卡出暂停点（每个 turn 的首次请求不停、不打断在途调用），browser 半经 `conversation.input.right` slot 在 composer 工具行渲染开关与放行控件，会话开关默认关闭（Config `defaultEnabled`）；另有键盘 Pause 键切换，以及模型空闲且输入为空时连按两次回车的「强制继续」（经 `agent.followup` 送一条内容为空的唤醒消息，不产生用户消息）；RPC 走插件向 webServer 自注册的 `/dsh-pause` 前缀路由。manifest 无 `engines.dsh`，当前窗口选中与 registry latest 均为 0.1.12，其六条 `@deepseek-ai/dsh*` peer 均为 `^0.4.0-rc.1`，按 `includePrerelease` 接纳 pinned 的 `0.4.1-alpha.1`，wrapper 因此无需 `exempt`。它的 `/dsh-pause` 路由围栏依赖已被移除的 `connection.requestRejection`，由本仓库 in-tree 的 `connection-compat` 按 `connection.admit()` 补回，两者成对保留（另有非 dsh 的 `@deepseek-ai/schemastery` peer，不进准入闸门）；`engines.node` 声明 `>=26.3.1`，与 harness 的 `^24.22.3 || >=26.13.1` 不同，profile 未开 `engine-strict` 故只告警。包声明 `dsh.bundle.patch`，由 `dsh plugin add` reconcile 进 `dsh.profile.bundles` 并自挂载 entry `dsh-pause`）
- [dsh-opencode-go](https://github.com/Duskriver/dsh-opencode-go) npm包（跟踪 `dsh-opencode-go@latest`；DeepSeek Harness 的 OpenCode Go 模型提供方与设置界面：账号池、额度与历史用量看板、模型目录、输入栏用量胶囊、侧栏控制台与 WebSocket / HTTP 传输；当前 release-age 窗口选中的 0.7.15 与 registry latest 0.7.16 的 `engines.dsh` 均为 `>=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0`，接纳 pinned 的 `0.4.1-alpha.1`，因此无需 `exempt`；残余风险是 0.7.15 的 `@deepseek-ai/cordis` peer 仍为 `~4.2.0 || ~4.2.2-alpha.3`、`@deepseek-ai/schemastery` 仍为旧区间（0.7.16 才加入 `~4.3.1-alpha.1` / `~0.4.1-alpha.1`），非 dsh peer 不进准入闸门；`engines.node` 为 `^24.22.3 || >=26.13.1`；发布包含预构建 `lib/`，包声明 `dsh.bundle.patch`，由 `dsh plugin add` reconcile 进 `dsh.profile.bundles` 并自挂载 entry `opencode-go`）
- [dsh-skill-mcp-center](https://github.com/Max-Null/dsh-skill-mcp-center) npm包（跟踪 `@max-null/dsh-skill-mcp-center@latest`；仓库侧只有 wrapper 的 `install.mjs`，包以发布形态提供预构建 `dist/` 与 `client.js`，无构建步骤。host 半 inject 为 `loader` / `tools` 并从 `ctx.skills` 读取技能目录；client 半在设置页新增「Skill & MCP」分区，`dsh-better-sidebar` 存在时另在右侧栏提供 MCP 实时状态面板（可选 peer，本工程未安装）。manifest 无 `engines.dsh`，当前窗口选中与 registry latest 均为 0.8.5，其 `@deepseek-ai/dsh*` peer 为 `>=0.1.1-rc.1 <0.3.0 || >=0.3.0-rc.2 <0.4.0-0 || >=0.4.0-alpha.1 <0.4.1-0`，上界 `<0.4.1-0` 仍不接纳 pinned 的 `0.4.1-alpha.1`，上游暂无更新版本，wrapper 因此传 `exempt` 按精确版本接受风险；声明 `dsh.bundle.patch`，entry id `skill-mcp-center`）
- [ds-harness-remote](https://github.com/liguobao/ds-harness-remote) npm包（跟踪 `ds-harness-remote@latest`；DSH Remote：低延迟 P2P 端到端加密的远程访问插件，PC / 移动端 / Remote Web 可远程继续本机 Harness 会话与工作区，不开放公网监听端口、无需路由端口转发；host 半向官方 `tools` service 注册 `remote_*` 工具组（列出在线机器与工作区、读写 / 创建会话、收发消息、上下传文件），client 半在设置页提供 Remote 面板。开发基线为 `dsh-v0.2.2-rc.1`；当前窗口选中与 registry latest 均为 0.6.13，其 manifest 无 `engines.dsh`，`@deepseek-ai/dsh*` peer 为多段区间（末段为 `>=0.3.0-alpha.1`），按 `includePrerelease` 覆盖 pinned 的 `0.4.1-alpha.1`、无需精确版本例外；声明 `dsh.bundle.patch`，由 `dsh plugin add` reconcile 进 `dsh.profile.bundles` 并自挂载 entry `ds-harness-remote`，bundle 层只插这一行、不含 dsh-TUI 条件行（上游注明「dsh-TUI 集成推迟到后续版本」，本版本只出 Desktop / Web Host 面），不写手工 insert；`@roamhq/wrtc` 是可选原生 WebRTC 依赖（安装失败按 optional 跳过）。与内建 `dsh-remote` 的本机后端 / Docker 连接方案相互独立，可同时安装）
- [dsh-you-should-know](https://github.com/lolipop-1x1/dsh-you-should-know) npm包（跟踪 `dsh-you-should-know@latest`；「You Should Know」任务提醒插件：host 半在主会话模型请求扩展点捕获完整请求快照，按步长后台用独立观察者模型（默认跟随主会话模型）判断值得理解的重要事实、方案取舍与背景知识，browser 半在输入框上方以可收起的浮层展示提醒，支持按需解释、标记已了解、带回主会话继续讨论与独立设置（语言 / 观察模型 / 步长 / 每轮上限）。manifest 无 `engines.dsh`，五条 `@deepseek-ai/dsh*` peer（`dsh-agent` / `dsh-client-connection` / `dsh-llm` / `dsh-session` / `dsh-storage-domain`）均为 `>=0.2.0-rc.2 <0.3.0-0`，上界不接纳 `0.4.1-alpha.1`，0.1.0 仍在窗口选版（registry latest 同为 0.1.0）；wrapper 传 `exempt` 按精确版本接受风险；另有非 dsh 的 `@deepseek-ai/cordis ^4.0.4 || ^4.0.5-alpha.1` peer（闸门不评估，运行时 cordis 4.x 线满足 `^4.0.4`）；`engines.node >=22.19.0` 无碍；发布包含预构建 `dist/`、无本地构建步骤；声明 `dsh.bundle.patch`，由 `dsh plugin add` reconcile 进 `dsh.profile.bundles` 并自挂载 entry `dsh-you-should-know`，不写手工 insert。**已知降级（`0.2.3-alpha.4`）**：0.1.0 的客户端半调用 `ctx.remote.session.modelCatalog()`，该 Remote 方法在 alpha.4 已迁到 `ctx.remote.models.catalog()`，因此设置页的「观察模型」目录加载失败、下拉为空；提醒、解释与标记等核心功能不受影响，上游尚无修复版本（registry 只有 0.1.0））
- connection-compat（in-tree 包，无构建、零运行时依赖）：`plugins/connection-compat/dsh-connection-compat/` 把 `@deepseek-ai/dsh-client-connection` 移除的 `connection.requestRejection` 补回 `connection` 服务，供仍用该方法做自注册 HTTP/WS 路由信任围栏的第三方插件（`dsh-pause`、`ds-harness-remote`、deep-whale 皮肤管理器）继续工作；实现是上游 `dsh-v0.2.2-rc.5` 的 `admit(request)` 委派，放行返回 `undefined`，拒绝返回 401、403 或 503。host 半按 Cordis 4.2 的关联服务键名注入 `connection:authentication`。包不声明 `dsh.bundle.patch`，wrapper 用显式 `mount` 写 insert 行 `connection-compat`。harness 恢复该方法、或依赖方改用 `admit` 后移除。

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
  `/desktop-tabs/api/*` routes (saved connections, `up`/`down`/`restart`/`shutdown`,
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
  (`dsh-pause`, `ds-harness-remote`, the deep-whale skin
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
- `plugin-market` — npm wrapper for the visual plugin market (browse/search and
  one-click install of community plugins), installing `dshmarket` at its
  registry `latest` (per the 安装方式 section). The release-age window selects
  1.89.1 while registry latest is 1.89.3; both declare `engines.dsh >=0.1.0-rc.7`
  and their `@deepseek-ai/dsh-settings` disjunctions include the 0.4 line, so
  both admit the pinned `0.4.1-alpha.1` and the wrapper passes no exemption. 1.70.x runs its own peer check under
  `includePrerelease`.
  `install.mjs` is the wrapper's only file. The
  package declares `dsh.bundle.patch`, so `dsh plugin add` mounts it through its
  own bundle layer. See the upstream repository.
- `ai-update` — in-tree plugin at `ai-update/dsh-ai-update`: browser-half
  bridge behind the update dialog's AI update buttons. The desktop shell
  posts a `dsh-gui:ai-update` message into the embedded page, and the plugin
  returns to the new-session home, selects the dsh-gui workspace there,
  auto-selects the 「智能体模式」(ptc) preset for the resulting blank session
  (the built-in Creator preset was removed since `dsh-v0.4.1-alpha.1`), and
  prefills the update prompt (it never creates a session directly). It
  declares `dsh.bundle.patch` and mounts through its own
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
  The window and registry latest both select 0.4.0-rc.1 for the manager and
  both skins. Each skin carries the peer
  `@deepseek-ai/dsh >=0.4.0-rc.1 <0.4.1-0`, whose `<0.4.1-0` upper bound
  excludes `0.4.1-alpha.1`, so the two skin installs pass `exempt` and accept
  their exact versions' risk until upstream publishes a compatible release;
  the manager's `>=0.2.3-alpha.2` peer has no upper bound and needs no
  exemption. The skins record `dshCompatibility` in
  `skin.json` (a display-only "validated against" label the manager UI shows;
  the admission gate reads the package peers). Every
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
  windows. Version 0.4.14's (the window selection; registry latest 0.4.15 is
  still inside the 24-hour window) eight `@deepseek-ai/dsh*` peers are unbounded
  `>=0.2.0-rc.1` ranges, so they admit `0.4.1-alpha.1` and the wrapper passes no
  exemption (its `dsh.compatibility.dshReleases` is display-only, not part of
  admission); the wrapper then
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
  tab when `dsh-better-sidebar` is installed (optional peer, not installed here). Its
  host half injects `loader` and `tools` and reads the skill catalog from
  `ctx.skills`. The package declares `dsh.bundle.patch`, so `dsh plugin add`
  reconciles it into `dsh.profile.bundles` and it mounts through its own bundle
  layer (entry id `skill-mcp-center`). No `engines.dsh` is declared; the window
  and registry latest both select version 0.8.5, whose `@deepseek-ai/dsh*`
  peers are `>=0.1.1-rc.1 <0.3.0 || >=0.3.0-rc.2 <0.4.0-0 || >=0.4.0-alpha.1 <0.4.1-0`;
  their `<0.4.1-0` upper bound still excludes the pinned `0.4.1-alpha.1` and
  upstream has published no newer release, so the wrapper passes `exempt` for
  that exact version. See the upstream `README.md`.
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
  `defaultEnabled: false`). The window and registry latest both select version
  0.1.12, whose six `@deepseek-ai/dsh*` peers are `^0.4.0-rc.1`, which admits
  the pinned `0.4.1-alpha.1` under `includePrerelease`; the wrapper passes no
  exemption (a non-dsh
  `@deepseek-ai/schemastery >=3.18.0` peer is also declared, which the admission
  gate does not evaluate). Its `/dsh-pause` route fence relies on the removed
  `connection.requestRejection`; the in-repo `connection-compat` plugin
  reinstates it on top of `connection.admit()`, so both must stay installed.
  `engines.node` is declared `>=26.3.1` (the harness's own range is
  `^24.22.3 || >=26.13.1`), but the profile runs pnpm without `engine-strict`
  and the prebuilt `lib/` uses no Node-26-only API. `dsh.client.inject` still
  names `@deepseek-ai/dsh-client-runtime`, which 0.2.2-rc.1 no longer ships —
  those are informational package edges (preflight/HMR), skipped when absent,
  so activation is unaffected. The package declares `dsh.bundle.patch`, so
  `dsh plugin add` reconciles it into `dsh.profile.bundles` and it mounts
  through its own bundle layer (entry id `dsh-pause`). See
  `dsh-pause/README.md`.
- `dsh-opencode-go` — npm-only wrapper installing `dsh-opencode-go` at its
  registry `latest` (`install.mjs` is the wrapper's only script). The plugin is
  a DeepSeek Harness OpenCode Go model provider with its settings page and
  sidebar console: an account pool, quota and usage dashboards, a Go model
  catalog, composer quota pills and a choice of WebSocket or HTTP transport.
  The window selects 0.7.15 while registry latest is 0.7.16; both declare
  `engines.dsh >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0`, which admits
  the pinned `0.4.1-alpha.1`, so the wrapper passes no exemption. Residual risk:
  0.7.15's `@deepseek-ai/cordis` peer is still `~4.2.0 || ~4.2.2-alpha.3` and
  `@deepseek-ai/schemastery` keeps its old range (0.7.16 adds
  `~4.3.1-alpha.1` / `~0.4.1-alpha.1`); these non-dsh peers are not part of the
  admission gate. The package
  declares `dsh.bundle.patch`, so `dsh plugin add` reconciles it into
  `dsh.profile.bundles` and it mounts through its own bundle layer (entry id
  `opencode-go`, name `dsh-opencode-go`). See `dsh-opencode-go/README.md`.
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
  `dsh-storage-domain`, all `>=0.2.0-rc.2 <0.3.0-0`) exclude the pinned
  `0.4.1-alpha.1` at their upper bound, so the wrapper passes `exempt` for the
  exact version; its non-dsh `@deepseek-ai/cordis ^4.0.4 || ^4.0.5-alpha.1` peer
  is not part of the gate (the runtime's 4.x cordis satisfies `^4.0.4`).
  The package declares `dsh.bundle.patch` and mounts through its own bundle
  layer (entry id `dsh-you-should-know`). Known degradation on
  `0.2.3-alpha.4`: version 0.1.0's browser half calls
  `ctx.remote.session.modelCatalog()`, a Remote method alpha.4 replaced with
  `ctx.remote.models.catalog()`, so the settings page's observer-model catalog
  fails to load and its dropdown stays empty; reminders, explanations and marking
  work as before and upstream has published no fix (the registry holds only
  0.1.0). See `dsh-you-should-know/README.md`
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
  No `engines.dsh` is declared; the window and registry latest both select
  0.6.13, whose `@deepseek-ai/dsh*` peers are multi-range clauses with last
  branch `>=0.3.0-alpha.1`, so they admit the pinned `0.4.1-alpha.1` runtime
  without an
  exemption. `@roamhq/wrtc` is an optional
  native WebRTC dependency (pnpm skips it when unavailable). Independent of
  the in-repo `dsh-remote` local-backend/Docker mode; both can be
  installed. See the upstream repository and https://dsh.r2049.cn/app.
- `harness` — a single flat wrapper at `harness/` that owns the plugins it
  installs: `install.mjs` only loads the sibling installers
  `cua-legacy.mjs`, `auto-review-legacy.mjs`, `browser-use.mjs`,
  `cua-windows.mjs` and `sidechat.mjs`. Installers
  stay flat in that directory; `skills/` (WSL skill templates) is its only
  subdirectory. Auto review itself is not installed here:
  `@deepseek-ai/dsh-experimental-auto-review` is a dsh runtime dependency listed
  in the harness's `OPTIONAL_BUNDLES`, and the plugin page (插件 → 自动权限模式,
  "Auto permission mode" in English)
  switches it into `dsh.profile.bundles`. Since `dsh-v0.4.0-alpha.1` the
  reviewer model is chosen through the built-in `auxiliary-model-auto-review`
  preference (`config.model` defaults to `primary`, may be `auxiliary` or
  `{ provider, model }`, and `config.reasoningEffort` overrides the effort);
  since `dsh-v0.4.1-alpha.1` Auto reviews all tool calls of one model response
  together with `safeCalls` defaulting to `true` (safe-only responses skip
  review). The former in-tree `dsh-auto-review-model` override was removed,
  and `harness/auto-review-legacy.mjs` retires its dependency, bundle selection
  and stale profile patch override from older profiles. Agent Teams is built into the
  `dsh-web-app` bundle (`ui-agent-team` row); its old
  `@deepseek-ai/dsh-experimental-agent-team-profile` bundle is retired (a profile
  that still lists it skips it with a warning). The wrapper derives no preset
  declaration from either.
  See `harness/README.md`.
  - `auto-review-legacy` — `harness/auto-review-legacy.mjs` retires the former
    in-tree `dsh-auto-review-model` package from older profiles: it strips a
    stale top-level `- id: auto-review-model` override (and legacy manual insert)
    from the profile patch, then removes the dependency through
    `dsh plugin ... remove`, which reconciles `dsh.profile.bundles` and prunes
    the link and lockfile entry. It is idempotent and does nothing on a clean
    profile. See `harness/README.md`.
  - `browser-use` — `harness/browser-use.mjs` installs the Playwright MCP
    browser provider from npm as two plain (non-bundle) packages:
    `@deepseek-ai/dsh-browser-use@0.4.1-alpha.1` (the exclusive browser-use
    provider registration service, `ctx.browserUse`) and
    `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp@0.4.1-alpha.1`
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
  - `computer-use` — no wrapper installs it any more. Since `0.3.0-rc.2`
    Computer Use is a built-in plugin of the `@deepseek-ai/dsh-web-app` bundle:
    its `cua.patch.yml` mounts `ui-cua` (`@deepseek-ai/dsh-cua`, the tools plus
    `cuaAccess`) and a `cua-runtime` group with `cua-provider-registry` (the
    exclusive `@deepseek-ai/dsh-computer-use` registration service), the
    `cua-windows` / `cua-macos` platform providers, `frame-forwarding`,
    `app-cast` and `cua-animations`, all gated by `cuaEnabled`. The switch is
    `ui-cua.enabled` in the profile's `cordis.patch.yml` (plugin page "built-in
    plugin settings → Computer Use", default `true` since `dsh-v0.4.1-alpha.1`).
    The old optional bundle
    `@deepseek-ai/dsh-cua-bundle` is retired; the runtime migrates a selected
    profile to `ui-cua.enabled: true`, and `harness/cua-windows.mjs` only
    removes the retired bundle from `dsh.profile.bundles` / `dependencies` on
    Windows (it no longer writes `enabled`, keeping the operator's existing
    `ui-cua` config keys). `ctx.computerUse` admits one
    provider, so the old wrapper rows (`computer-use` /
    `computer-use-cua-driver-native`) must be removed: when both are present one
    side wins and the cua chain reports `service "computerUse" has been
    registered`, which the client shows as `Service "cuaAccess" is unavailable`.
    `harness/cua-legacy.mjs` does that cleanup on every platform on the next
    install/build: it strips the two manual insert rows and removes the old
    `@deepseek-ai/dsh-computer-use` /
    `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native` dependencies
    through `dsh plugin remove`. Removing the old dependencies matters beyond
    the service conflict: the `0.2.2-alpha.2` native provider depends on
    `@deepseek-ai/dsh-mcp-client@0.2.2-alpha.2`, which pnpm hoists to the
    profile root and shadows the runtime's `0.3.0-rc.2` copy, so creating a new
    session fails with `McpClient.McpClientHost is not a constructor`.
    On Windows the `cua-windows` row needs no `config.helperPath` since
    `0.2.3-alpha.4`: the published npm package and the packaged desktop app
    both carry `native/bin/win-<arch>/dsh-cua-windows.exe`, and the provider
    resolves it from its own package root (rewriting `app.asar` to
    `app.asar.unpacked`); `harness/cua-windows.mjs` removes the `helperPath`
    override it wrote while the package shipped no binary, keeping a helper
    path an operator set to something else.
    See `harness/README.md`.
