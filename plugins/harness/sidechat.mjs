/**
 * Side conversations wrapper: installs the official experimental
 * `@deepseek-ai/dsh-client-ui-sidechat` package into the selected profile.
 *
 * Source — npm, no local package: the client plugin registers the `/side`
 * command, the `sidechat` resource provider and the right-Sidebar tab type.
 * The command forks the conversation at its latest completed Turn (the
 * ordinary fork's omitted cut) and opens the child as a tab in the right
 * Sidebar of the conversation on screen. The Host half provides the
 * `sidechat.fork` and `sidechat.archiveUnused` Remotes plus the
 * `sideConversations` projection, and appends a
 * `plugin:client-ui-sidechat/forked` record to the source session. Side
 * children record `origin: 'side'`, so the left Sidebar does not list them,
 * every `/side` creates its own child, and a subagent conversation declines
 * the command.
 *
 * The package declares `dsh.bundle.patch`, so `dsh plugin add` reconciles it
 * into the profile's `dsh.profile.bundles` and its bundle layer inserts the
 * `ui-sidechat` row after the shipped Web layers. This script passes no
 * `mount`: a manual insert would double-mount the package.
 *
 * The version is pinned to the harness revision this repository builds against:
 * `@deepseek-ai/dsh-client-ui-sidechat@0.4.1-alpha.1` shares the
 * `dsh-v0.4.1-alpha.1` release. This group is the one npm wrapper set that keeps
 * exact versions instead of tracking npm `latest`, and the pin moves in lockstep
 * with the harness upgrade flow. The package is experimental, so the default
 * profile does not install it and the Community Market cannot carry it.
 * The package carries the start-page card, selection capsule, `sidechat.new`
 * shortcut and unused-child archiving; the bundle patch, the `ui-sidechat`
 * row and the wrapper's mount path stay unchanged.
 *
 * Writes only under DSH_HOME (default `<runtime-root>/.dsh`); this installer
 * lives under `plugins/harness/` — the group of official dsh-family plugins —
 * and is loaded by `plugins/harness/install.mjs`; it also runs standalone.
 */

import { installNpmPlugin } from '../../scripts/plugin-install.mjs'

/** Exact npm spec pinned to the pinned harness revision. */
const SIDECHAT_SPEC = '@deepseek-ai/dsh-client-ui-sidechat@0.4.1-alpha.1'

await installNpmPlugin({
  id: 'sidechat',
  packageSpec: SIDECHAT_SPEC,
})
