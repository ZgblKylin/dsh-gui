#!/usr/bin/env node
/**
 * install.mjs — install the dsh-web-ui plugin bodies into the web profile
 * (per plugins/README.md's 安装方式 section: 安装部分内容, from npm).
 *
 * Three plugin packages of the dsh-web-ui distribution repo are installed, each
 * tracking its own registry `latest`: the shared pipeline resolves one exact
 * version per package at install time and skips the install when that version is
 * already there. The three are published from one distribution repo and are
 * normally released together; the package names below are this wrapper's
 * install set (upstream renamed itself to dsh-web and the settings-bridge
 * source directory to packages/dsh-web-settings in v0.3.x):
 *
 * 1. the `dsh-web-ui-settings` compatibility bundle
 *    (`@linxin666/dsh-client-ui-web-ui-settings`);
 * 2. the `dsh-skill-explorer` skill center
 *    (`@linxin666/dsh-client-ui-skill-explorer`): browse loaded skills
 *    by source (bundled / project / user / custom / runtime), enable/disable,
 *    create and delete, in a web GUI panel;
 * 3. the `dsh-usage` usage-statistics plugin (`@linxin666/dsh-usage`):
 *    per-provider balance and coding-plan quota probes plus a live token
 *    ledger, rendered as a first-level "Usage statistics" settings section.
 *
 * The `dsh-model-capabilities` package
 * (`@linxin666/dsh-client-ui-model-capabilities`) is not installed: model input
 * types are declared on the official Models page, and its remaining
 * provider-disable archive is not part of this wrapper's install set.
 *
 * `dsh-plugin-manager` (`@linxin666/dsh-client-ui-plugin-manager`) stays out of
 * this wrapper's install set. Through v0.4.4 the reason was a hard conflict: the
 * official `@deepseek-ai/dsh-web-app` bundle claims the `ui-plugin-manager`
 * loader id, and the upstream package's own bundle patch inserted the SAME id.
 * A duplicate id across bundle layers is not a boot failure — `vendor/loader`
 * reuses one Entry per id and the last row wins — but the collision is fatal to
 * the feature, because only one of the two rows survives; the upstream package
 * contributes a `plugins.detail.section` block INTO the official Plugins page
 * (the seat the official `@deepseek-ai/dsh-client-ui-plugin-manager` declares),
 * so shadowing that row removes the page its own UI needs. v0.4.5 resolves that
 * upstream: its patch now claims its own `ui-plugin-manager-update-check` id, so
 * the package is installable again. It still stays out here, because re-adding a
 * plugin is a composition change of its own and this wrapper only follows the
 * published distribution releases; install it deliberately (under its own id)
 * when it is wanted — see the dsh-plugin-uninstall skill.
 *
 * The three remaining packages each declare their own `dsh.bundle.patch`, so
 * `dsh plugin add`
 * reconciles them into `dsh.profile.bundles` and each mounts through its own
 * bundle layer — no manual cordis mount is written (that would double-mount).
 * The settings bridge exposes the `webUiSettings` compatibility binder to
 * dsh-web family plugins that declare it (the `@linxin666/dsh-pet` companion
 * is no longer installed here — the PC2005-cloud `dsh-pet` desktop pet has
 * its own wrapper at `plugins/dsh-pet/`).
 *
 * This wrapper does not install the `dsh-liangshen` host plugin (梁神模式) or
 * its agent preset. Since harness dsh-v0.1.7-rc.2 a preset is a declarative
 * `@deepseek-ai/dsh-agent-preset` row in a profile Cordis patch, and the retired
 * `.dsh/.agent-presets/` directory is no longer discovered — a distribution
 * repo that still syncs a preset there would not reach the roster. That stays
 * outside this wrapper's scope either way.
 *
 * No other dsh-web-ui package (skins, community-plugins, ...) and no agent
 * preset from the distribution repo is installed here.
 *
 * Target: `$DSH_HOME/profiles/web/`. `DSH_HOME` is pinned to `<runtime-root>/.dsh`
 * by the desktop shell; this script honors an explicit `DSH_HOME` override
 * (the build passes one) and otherwise pins the same runtime-root default.
 */

import { installNpmPlugin } from '../../scripts/plugin-install.mjs'

await installNpmPlugin({
  id: 'dsh-web-ui-settings',
  packageSpec: '@linxin666/dsh-client-ui-web-ui-settings@latest',
})

// skill-explorer：DSH 技能中心面板，按来源（bundled/project/user/custom/runtime）
// 浏览已加载技能、启停、创建与删除。v0.4.38 起技能中心使用原生布局座位面板，
// dsh.client.inject 含 @deepseek-ai/dsh-client-ui-layout（由官方 web-app bundle
// 的 ui-layout 行提供，声明 main 与 sidebar.panellist 座位）；三包窗口选中的
// 0.4.41（registry latest 0.4.44 仍在 24h 窗口内）的 engines.dsh 与
// `@deepseek-ai/dsh` peer 均为 >=0.4.0-rc.2，接纳 pinned harness
// 0.4.1-alpha.1，无需 exempt。
await installNpmPlugin({
  id: 'dsh-skill-explorer',
  packageSpec: '@linxin666/dsh-client-ui-skill-explorer@latest',
})

// dsh-usage：使用统计（多 provider 余额与编程套餐探测 + 实时 token 台账 +
// 设置页一级分区「使用统计」）。宠物公告气泡读取可选的 `pet` 服务，本工程安装的
// PC2005-cloud dsh-pet 不提供该服务，气泡静默，其余功能不受影响。
await installNpmPlugin({
  id: 'dsh-usage',
  packageSpec: '@linxin666/dsh-usage@latest',
})
