# dsh-pet 排查与清理手册（reminder）

`dsh-pet` 在两个无直接关系的仓库中同名存在，历史与"检查更新"流程中容易混为一谈。
本页是出现问题时**优先翻阅**的快速定位 + 清理清单；其余更新/构建故障见
`docs/dsh-gui/update-check.md`、`docs/dsh-gui/2026-08-30-harness-upgrade-v0-1-2-alpha-1-build-failure.md`。

> 本页命令中的 `.dsh\...`、`.harness\...` 相对**运行时根**（嵌套布局下是仓库根的父目录）；从仓库根执行时加 `..\` 前缀，或先 `Set-Location` 到运行时根。`$DSH_HOME` 的默认值即该目录下的 `.dsh`。

## 1. 两个 dsh-pet，先分清是谁

| | `@linxin666/dsh-pet`（鲸鱼娘） | `dsh-pet`（PC2005-cloud） |
| --- | --- | --- |
| 上游 | `zhu1090093659/dsh-web` 的 `packages/dsh-pet` | `PC2005-cloud/dsh-pet`（包在仓库内 `dsh-pet/` 子目录） |
| 形态 | 浏览器 overlay，无桌面模式 | 浏览器 overlay + **可选** Electron 透明桌面小窗 |
| Loader entry id | `pet` | `pet` |
| webserver 路由 | `/api/pet` | `/dsh-pet-7340`（v0.1.8 起；旧版 `/pet`） |
| 本仓库 wrapper | ~~`plugins/dsh-web-ui`~~（已移除安装） | `plugins/dsh-pet`（npm `dsh-pet@0.4.6`） |
| 安装状态 | 未安装 | **默认安装**（wrapper 不再传 `skip`；安装后注入 `display:"web"` 桌面屏蔽） |
| 用户配置 | `$DSH_HOME/pet.json` | `$DSH_HOME/dsh-pet/main-config.jsonc`（旧的 `main-config.json` 仍被读取并在启动时迁移） |

> 本仓库默认 profile（检测于 2026-09-13）：PC2005 `dsh-pet` 已安装（依赖 `dsh-pet`、
> bundles 含 `dsh-pet`、`node_modules/dsh-pet` 存在）；鲸鱼娘 `@linxin666/dsh-pet`
> 未安装、`node_modules` 无残留，仅 `.dsh/gui/npm-installs.json` 保留其旧登记（见 §4.3）。

## 2. 症状 → 可能原因速查

| 症状（启动/运行） | 可能原因 | 处置 |
| --- | --- | --- |
| `duplicate loader entry id: pet` / `failed to apply loader entry pet`，Harness 无法启动 | 同一 profile 里 `@linxin666/dsh-pet` 与 `dsh-pet`（或手工 patch 行）**同时**用 entry `pet` | §3.1 → 卸载其一（建议卸鲸鱼），§4.1 |
| `webserver: duplicate prefix route "/pet"` | 装了 **<0.1.8** 的 PC2005 `dsh-pet`（旧路由 `/pet`）且与其它 `/pet` 插件共存 | 升级到 ≥0.1.8（现 v0.3.7）；参考上游 issue [#16](https://github.com/PC2005-cloud/dsh-pet/issues/16)（已修复，0.1.8 起 `/dsh-pet-7340`） |
| 加载 plugin `dsh-pet` 报 `missed the module table` / client 失败 | 发布包的 `dsh.client.inject` 声明了模块表里没有的模块 | 当前 pinned harness（dsh 0.3.0-alpha.1）下以 `exempt` 精确版本例外安装即可：`dsh.client.inject` 只是模块图排序信息（client-modules 只解析 `dsh.client.external` 边），缺失不影响加载；v0.3.7 该声明只列 `@deepseek-ai/dsh-client-connection`（随 web-app bundle 挂载），client 半的本地 inject 为 `slots / locale / connection / remote / remote.commands / commandUi`（§4.2） |
| `pet` 插件行停在 PENDING / 不激活 | host 半 inject 为 `webServer / agentDefaultModel / credentials / llm / commands`，服务由 base 与 web-app bundle 提供，正常组合下可激活 | 若仍 PENDING，按 `dsh --dump-config` 核对上述 inject 服务是否缺失；`commandUi` 由 web-app bundle 挂载，`/pet` 选择框需其就绪（§4.2） |
| 系统通知不弹 / 控制台报 `api.events` 相关错误 | 通知走 host 转发（`session/event` / `agent/error` → `/dsh-pet-7340/notify` 轮询）；装了用 DSH 0.1.5 已移除的 `ctx.connection.api.events.mux/host` 的旧版本 | 升级到 v0.3.7 并重启；浏览器权限由 dsh-gui 壳层 WebView2 授权弹窗处理（见 `src-tauri/src/views.rs`） |
| 碎碎念 / 对话没有配图 | 配图开关 `whisperImageEnabled` / `chatImageEnabled` 上游内置默认**开启**；取图还要求发布包内含 `assets/memes/`（上游 `prepack-check.js` 强制校验），用户层显式写 `false` 即关闭 | 需要配图时在设置页开启对应开关；确认用户层未把该字段写成 `false` |
| 意外出现独立 Electron 小窗 / 自动下载 Electron 到 `$DSH_HOME/electron/` | 某宠物 `display` 为 `desktop`/`both`（内置默认是 `both`） | §3.2 注入 `display:"web"`；已有窗口需重启或保存一次设置页才停 |
| 设置卡提示"命名空间未暴露" | 只有鲸鱼娘 family 插件依赖 `webUiSettings` 桥；PC2005 `dsh-pet` 用自己的 `/dsh-pet-7340/config`，不依赖该桥 | 与 `dsh-pet` 无关；若要鲸鱼娘设置卡需装 `@linxin666/dsh-client-ui-web-ui-settings`（由 `plugins/dsh-web-ui` wrapper 默认安装 `0.4.8`） |

## 3. 快速排查命令

```powershell
# 3.1 谁在 Loader 组合里（依赖 + bundles + 手工 patch 行）
$p = Get-Content .dsh\profiles\web\package.json -Raw | ConvertFrom-Json
$p.dependencies.PSObject.Properties | ? Name -match 'pet'          # 依赖
$p.dsh.profile.bundles | Select-String 'pet'                        # bundle 层
Select-String -Path .dsh\profiles\web\cordis.patch.yml -Pattern 'pet' -SimpleMatch   # 手工行

# 3.2 桌面模式当前生效宠物（display 决定是否拉 Electron）
# 生效文件优先 main-config.jsonc，回落到迁移前的 main-config.json
$f = '.dsh\dsh-pet\main-config.jsonc'; if (-not (Test-Path $f)) { $f = '.dsh\dsh-pet\main-config.json' }
Get-Content $f -ErrorAction SilentlyContinue                          # 不存在 = 未注入
(Get-Content $f -Raw | ConvertFrom-Json).pets | Select-Object id, display, size   # 文件含 JSONC 注释时改用文本查看

# 3.3 node_modules 残留
Test-Path .dsh\profiles\web\node_modules\dsh-pet
Test-Path .dsh\profiles\web\node_modules\@linxin666\dsh-pet
Get-ChildItem .dsh\profiles\web\node_modules -Directory -Filter '*pet*'

# 3.4 npm 安装登记（含被跳过仍记录的包）
if (Test-Path .dsh\gui\npm-installs.json) { Get-Content .dsh\gui\npm-installs.json -Raw }

# 3.5 最终 Loader 组合核对（重启前先看树）
$env:DSH_HOME = 'E:\Git\dsh-gui\.dsh'
node deepseek-harness/apps/cli/lib/bin.js --profile web --dump-config
```

## 4. 清理与迁移

### 4.1 卸载鲸鱼娘 `@linxin666/dsh-pet`（从 web-ui wrapper 中移除后，残留需手工清）

```powershell
$env:DSH_HOME = 'E:\Git\dsh-gui\.dsh'
node deepseek-harness/apps/cli/lib/bin.js plugin --profile web remove @linxin666/dsh-pet
# 会同时清：package.json 依赖 + dsh.profile.bundles 条目 + node_modules/@linxin666/dsh-pet
# 之后 entry `pet` 让出，PC2005 dsh-pet 才可安全安装。
```

### 4.2 PC2005 `dsh-pet` 安装 / 重建

```powershell
$env:DSH_HOME = 'E:\Git\dsh-gui\.dsh'
node plugins/dsh-pet/install.mjs        # npm 受管安装 dsh-pet@0.4.6 + 注入桌面屏蔽配置
```

> wrapper 不向 `installNpmPlugin` 传 `skip`：`npm run install:plugins` /
> `npm run build` 默认安装，无需 `DSH_PLUGIN_FORCE_INSTALL`。v0.4.6 的 9 条
> `@deepseek-ai/dsh*` peer 均为 `^0.2.0-rc.1`，上界 `<0.3.0-0` 不接纳当前 pinned
> harness（dsh 0.3.0-alpha.1），wrapper 因此传 `exempt` 授予精确版本例外；上游放宽
> 区间后删掉 `exempt` 即可，旧版本的例外条目可留在 `compatibility.json` 里。host 半 inject 为
> `webServer / agentDefaultModel / credentials / llm / commands`；client 半本地
> inject 为 `slots / locale / connection / remote / remote.commands / commandUi`，
> `commandUi`（官方 `dsh-client-ui-commands` 的「/」命令服务，随 web-app bundle
> 挂载）就绪后 `/pet` 选择框才注册。系统通知走 host 转发通道（host 半监听
> `session/event` / `agent/error`，浏览器半轮询 `/dsh-pet-7340/notify`）。用户层
> 配置为 `main-config.jsonc`，迁移前的 `main-config.json` 由插件在启动时重命名。
> client 半声明层的 `dsh.client.inject` 只列
> `@deepseek-ai/dsh-client-connection`（随 web-app bundle 挂载），是模块图排序
> 信息（client-modules 只解析 `dsh.client.external` 边），缺失不影响加载。

### 4.3 清理 npm 安装登记残留（运行时缓存，仅美观）

`installNpmPlugin` 在跳过前也会把包名写进 `.dsh/gui/npm-installs.json`
（设计如此：让「检查更新」能看到上游 npm 何时发布）。旧登记不会自动消失：

```powershell
# 删掉整份缓存的 `@linxin666/dsh-pet` 一行；或直接重建（下例只留仍在安装的包）
$f = '.dsh\gui\npm-installs.json'
$arr = (Get-Content $f -Raw | ConvertFrom-Json) -ne '@linxin666/dsh-pet'
Set-Content $f ($arr | ConvertTo-Json) -Encoding utf8
```

影响：仅「检查更新」对 web-ui 行显示的 npm 状态；不改任何运行时组合。

### 4.4 重置桌面屏蔽注入 / 恢复桌面模式

```powershell
# 重新注入（删除后重跑 install.mjs 会重建 display:"web" 的默认宠物）
Remove-Item .dsh\dsh-pet\main-config.jsonc -ErrorAction SilentlyContinue
Remove-Item .dsh\dsh-pet\main-config.json -ErrorAction SilentlyContinue
node plugins/dsh-pet/install.mjs        # 仅当插件已装进 profile 才写
# 手动改 display 即恢复桌面：把用户层配置里宠物的 display 改为 desktop / both
```

> 时序提醒：`hasDesktopPet` 只在插件**激活**与设置页保存（PUT/DELETE，触发
> `syncDesktop`）时重算。安装脚本在插件首启前写配置 = 生效；若桌面窗口已在跑，
> 改配置后要**重启 DSH 或保存一次设置页**才会停掉既有 Electron。

### 4.5 释放 Electron 磁盘占用（如确定不用桌面模式）

```powershell
# dsh-pet 的默认落地目录是 $DSH_HOME/electron（上游默认 ~/.dsh/electron）
(Get-ChildItem .dsh\electron -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum  # 占用字节
Remove-Item .dsh\electron -Recurse -Force -ErrorAction SilentlyContinue   # 确认无用再删
```

## 5. 完成后验证

```powershell
# 默认安装（wrapper 不再跳过）：依赖 + bundle 层 + node_modules 都应在
Test-Path .dsh\profiles\web\node_modules\dsh-pet          # True
Test-Path .dsh\profiles\web\node_modules\@linxin666\dsh-pet  # False（鲸鱼娘已不安装）
Select-String -Path .dsh\profiles\web\cordis.patch.yml -Pattern 'pet' -SimpleMatch  # 无输出（bundle 层挂载，无手工行）
# 桌面屏蔽生效
$f = '.dsh\dsh-pet\main-config.jsonc'; if (-not (Test-Path $f)) { $f = '.dsh\dsh-pet\main-config.json' }
(Get-Content $f -Raw | ConvertFrom-Json).pets.display  # web
# 重启后无 pet 相关 FAILED / PENDING fiber
```

## 6. 相关文件速查

- wrapper：`plugins/dsh-pet/{install.mjs,inject-config.mjs,README.md}`；安装目标是 npm 发布包 `dsh-pet`（wrapper 以 `dsh-pet@latest` 跟踪 registry latest，安装时解析成精确版本；仓库内没有本地源码 checkout）
- 安装实现（wrapper 内）：`plugins/dsh-pet/install.mjs` 的 `installNpmPlugin` 调用（精确版本，不传 `skip`）；登记与通用机制：`scripts/plugin-install.mjs`（`recordNpmInstall`、`skipInstall`）
- 更新检查：`docs/dsh-gui/update-check.md`、`src-tauri/src/update.rs`
- 上游：`https://github.com/PC2005-cloud/dsh-pet`（issue [#16](https://github.com/PC2005-cloud/dsh-pet/issues/16) = 路由冲突，已修）