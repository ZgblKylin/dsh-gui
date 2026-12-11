#!/usr/bin/env node
// plugins/dsh-pet/install.mjs — PC2005-cloud/dsh-pet（npm 包名 dsh-pet）wrapper。
//
// 来源：npm 发布包 `dsh-pet`，spec 为 `dsh-pet@latest`：安装时由共享流水线查询
//   registry 的 latest 精确版本并安装该版本，已装同一版本时跳过；上游发布新版本后
//   重跑本脚本即可升级，仓库内不维护版本号。与其它 npm 型 wrapper 同一通道。
//
// 兼容性：9 条 `@deepseek-ai/dsh*` peer 均为 `^0.2.0-rc.1`（等价
//   `>=0.2.0-rc.1 <0.3.0-0`），上界不接纳本仓库 pin 的 harness
//   `dsh-v0.3.0-alpha.1`，且上游尚无覆盖 0.3 线的发布，因此本 wrapper 传
//   `exempt` 按精确版本接受风险：准入闸门因此放行该版本，启动期 bundle 层不再
//   被跳过。例外按「精确包版本 + 精确运行时版本」生效，下一次 harness 升级自动
//   失效。0.3.0-alpha.1 的接口核查（`git diff dsh-v0.2.3-alpha.4..dsh-v0.3.0-alpha.1`）
//   显示它 inject 的服务（host webserver / agentDefaultModel / credentials / llm /
//   commands / connection，browser slots / locale / connection / remote /
//   remote.commands / commandUi）与客户端插槽均未改签名。host 半 inject 为
//   `webServer / agentDefaultModel / credentials / llm / commands / connection`：其中
//   `agentDefaultModel` 由本仓库 pin 的 base bundle
//   （@deepseek-ai/dsh-agent-default-model）提供，其余服务随 base 与 web-app bundle
//   挂载，host 半可正常激活。浏览器半在 `src/client/app.ts` 声明本地 inject
//   `slots / locale / connection / remote / remote.commands / commandUi`：`commandUi`
//   是官方 dsh-client-ui-commands 的「/」命令服务，随 web-app bundle 挂载，`/pet`
//   选择框注册有保障；声明层 `dsh.client.inject` 只列
//   `@deepseek-ai/dsh-client-connection`（随 web-app bundle 挂载）。系统通知走 host
//   转发通道：host 半监听 `session/event` 与 `agent/error`，把帧落在
//   `/dsh-pet-7340/notify`，浏览器半轮询该路由。故本 wrapper 不默认跳过。
//
// 桌面屏蔽：插件真正装入 profile 后，向用户层配置注入 display:"web" 的默认宠物
//   （见 inject-config.mjs），使任何宠物都不落在 desktop/both → 不拉起独立 Electron
//   进程、不下载 Electron。
//
// Target: `$DSH_HOME/profiles/web/`。`DSH_HOME` 缺省仓库内 `<runtime-root>/.dsh`，
//   显式传入的 DSH_HOME 优先（与共享流水线一致）。

import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { installNpmPlugin } from '../../scripts/plugin-install.mjs'
import { WEB_HOME } from '../../scripts/toolchain.mjs'
import { injectPetConfig, petConfigPath } from './inject-config.mjs'

const ID = 'dsh-pet'
// 跟踪 registry 的 latest，精确版本由共享流水线在安装时解析。
const PACKAGE_SPEC = 'dsh-pet@latest'

await installNpmPlugin({
  id: ID,
  packageSpec: PACKAGE_SPEC,
  exempt:
    'The current dsh-pet release declares nine @deepseek-ai/dsh* peers at ^0.2.0-rc.1, '
    + 'whose <0.3.0-0 upper bound excludes the pinned dsh-v0.3.0-alpha.1 runtime, and '
    + 'upstream has published no release covering the 0.3 line; the exact version is '
    + 'accepted as risked until upstream widens the range. The exemption is keyed by '
    + 'exact package version and exact runtime version, so the next harness upgrade '
    + 'invalidates it.',
})

// 注入只在该插件实际位于 profile 时执行（默认跳过时没有包可注入，也不该留孤儿配置）。
// profile 用 hoisted linker（pinProfileStore 写入），包落在 node_modules/dsh-pet。
const dshHome = process.env.DSH_HOME ?? WEB_HOME
const installed = existsSync(
  join(dshHome, 'profiles', 'web', 'node_modules', 'dsh-pet', 'package.json'),
)
if (!installed) {
  console.log(
    `  dsh-pet not present in profile (install failed) — ` +
      `desktop-block config injection skipped.`,
  )
} else {
  const target = petConfigPath(dshHome)
  mkdirSync(dirname(target), { recursive: true })
  const result = injectPetConfig(target)
  const label =
    result === 'created'
      ? 'created'
      : result === 'patched'
        ? 'patched (display -> web)'
        : 'left untouched (display already configured)'
  console.log(`  dsh-pet user config ${label}: ${target}`)
}
