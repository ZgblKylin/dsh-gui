/**
 * Harness plugins wrapper: installs every official dsh-family plugin as one
 * flat group.
 *
 * `plugins/harness/` holds only plugins that ship with the dsh project
 * (`@deepseek-ai/dsh-*` packages). Each plugin's install logic is its own flat
 * `.mjs` installer in this directory; this first-level entry runs them in
 * order. Loading an installer is that install: each ends with its top-level
 * install calls, and each also runs standalone.
 */

import './cua-legacy.mjs'
import './auto-review-legacy.mjs'
import './browser-use.mjs'
import './cua-windows.mjs'
import './sidechat.mjs'
