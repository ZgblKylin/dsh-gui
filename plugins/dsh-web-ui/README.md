# plugins/dsh-web-ui

`dsh-web-ui` 的 wrapper。这个 wrapper 安装该发行仓库中的**插件本体**，全部以 npm
包形式安装进 web profile，每个包跟踪自己的 registry `latest`（见 `plugins/README.md`
的「安装方式」一节）：

1. **`dsh-web-ui-settings` 兼容设置桥**
   （`@linxin666/dsh-client-ui-web-ui-settings`，排在最前）；
2. **`dsh-skill-explorer` 技能中心面板**
   （`@linxin666/dsh-client-ui-skill-explorer`）；
3. **`dsh-usage` 使用统计**
   （`@linxin666/dsh-usage`）。

安装脚本把 spec 写成 `<包名>@latest`：`installNpmPlugin` 在安装前向 registry 解析
出精确版本再交给 pnpm，已装同一版本时跳过。pnpm 11 的 24h `minimumReleaseAge`
门禁只影响直接交给它的 tag/范围，因此这条路径不会静默装回旧版本；升级不需要改动
仓库，上游发布后重跑安装即可。

三个包当前窗口选中的 0.4.41（registry latest 0.4.44 仍在 24h 窗口内）以 `engines.dsh >=0.4.0-rc.2` 与 `@deepseek-ai/dsh >=0.4.0-rc.1` 声明兼容，本工程 pinned 的 `dsh-v0.4.1-alpha.1` 满足该声明（准入闸门在 `includePrerelease` 判定下接纳 0.4.1-alpha.1，因此无需 `exempt`）。发布包另提供 `locale/en.json` 与 `locale/zh.json`，面板文案跟随界面语言；`dsh-usage` 的 `engines.node` 为 `>=24.9.0`（harness 为 `^24.22.3 || >=26.13.1`）。

> **`dsh-plugin-manager`（`@linxin666/dsh-client-ui-plugin-manager`）不由本 wrapper 安装。**
> 直到 v0.4.4，排除原因是硬冲突：官方 `@deepseek-ai/dsh-web-app` bundle 自带
> `ui-plugin-manager` loader 行，而该包的 bundle patch 写入同 id，覆盖会连带抹掉官方
> Plugins 页座位，而上游包正是把自己的 `plugins.detail.section` 块加进该页。v0.4.5 已在
> 上游解决：其 patch 改用自有 id `ui-plugin-manager-update-check`，该包因此重新可安装；
> 本 wrapper 仍不安装它，因为「加回一个插件」是独立的组合决策，不属于跟随上游发布的
> 版本 bump。详见「已移除插件」一节。

不安装 dsh-web-ui 的其他任何包、插件、皮肤，也不安装其 agent preset（agent
preset 属于 `presets/` 流程，不在本 wrapper）。`dsh-liangshen`（梁神模式）与其
agent preset 不由本 wrapper 安装：该 preset 由插件的 host 启动写出，而自
`dsh-v0.1.7-rc.2` 起 preset 是 profile patch 里的 `@deepseek-ai/dsh-agent-preset`
声明行、`.dsh/.agent-presets/` 目录已不再被发现——若上游仍写目录，它不会进入
roster。

## 目录

```text
plugins/dsh-web-ui/
├─ install.mjs                          # npm 安装 dsh-web-ui-settings /
│                                       #   dsh-skill-explorer / dsh-usage
└─ README.md                            # 本说明
```

## 安装范围

### dsh-web-ui-settings + dsh-skill-explorer + dsh-usage

当前 DSH 的 `dsh-host-apiproxy` 只向 web 设置页暴露硬编码的
`WEB_SETTINGS_NAMESPACES`，不包含第三方插件的设置命名空间。`dsh-web-ui-settings`
在 host 侧提供 loopback-only 的设置桥路由，在浏览器侧把 `webUiSettings` 兼容
binder 注入给声明它的家族插件；没有它时，依赖 `webUiSettings` 的插件设置卡
只能显示“命名空间未暴露”的提示。

`dsh-skill-explorer` 是 DSH 技能中心：按来源（bundled / project / user /
custom / runtime）浏览已加载技能、启停、创建与删除；仅依赖官方 locale /
renderer 服务，作为独立 bundle 层自挂载。面板提供搜索框（按名称或描述过滤，
名称命中优先，与工作区选择器叠加），并支持多工作区展示。

`dsh-usage` 是使用统计：host 半区按轮询周期（默认 60 秒）探测各 provider 的余额
与编程套餐配额，并从 `session/event` 折叠实时 token 台账（持久化到
`$DSH_HOME/dsh-usage/usage-ledger.json`，按本地日保留）；设置页一级分区「使用统计」
提供用量 / 个人套餐 / Token 银行三个页签。API key 经宿主凭据缝解析，不进入浏览器。
宠物公告气泡读取可选的 `pet` 服务，本工程安装的 `plugins/dsh-pet/`（PC2005-cloud
的 `dsh-pet`）不提供该服务，因此气泡静默，其余功能不受影响。

安装步骤：共享管线的 `installNpmPlugin()` 依次把三个 `@latest` spec 解析成当前
精确版本并执行

```powershell
dsh plugin --profile web add @linxin666/dsh-client-ui-web-ui-settings@<latest>
dsh plugin --profile web add @linxin666/dsh-client-ui-skill-explorer@<latest>
dsh plugin --profile web add @linxin666/dsh-usage@<latest>
```

三个包都声明 `dsh.bundle.patch`，`dsh plugin add` 会自动 reconcile 进 profile
的 bundle 列表，无需手工 cordis 挂载。

安装目标：

```text
.dsh/profiles/web/package.json    # 三个 npm 依赖 + dsh.profile.bundles
```

其中 `DSH_HOME` 与 dsh-gui 的其他 install 脚本一致：显式传入的
`DSH_HOME` 优先，缺省为仓库内 `<dsh-gui>/.dsh`。

**不会安装 / 不会执行：**

- `dsh-liangshen` host 插件（梁神模式）及其 agent preset——该 preset 由插件的
  host 启动同步，本 wrapper 不安装；
- `dsh-remote-web-ui`、`dsh-skins`、`dsh-web-all`（v0.3.x 起，旧名
  `dsh-web-ui-all`）等 dsh-web 其他 package；
- `@linxin666/dsh-client-ui-model-capabilities`（模型能力）——已从本工程移除，
  不再安装，见「已移除插件」一节；
- `@linxin666/dsh-client-ui-task-board`（任务板）与
  `@linxin666/dsh-session-archive`（会话归档管理）——已从本工程移除，不再安装，
  见「已移除插件」一节；
- `@linxin666/dsh-pet`（鲸鱼娘桌宠）——由
  `plugins/dsh-pet/`（PC2005-cloud 的 dsh-pet）独立 wrapper 安装；
- `@linxin666/dsh-client-ui-plugin-manager`（插件管理器 Tab）——不安装：v0.4.4 及以前
  其 bundle patch 与官方 `@deepseek-ai/dsh-web-app` bundle 的 `ui-plugin-manager` 行
  同 id，重复 id 不再是启动错误，但同 id 覆盖会连带抹掉官方 Plugins 页座位；v0.4.5
  起上游改用自有 id `ui-plugin-manager-update-check`、冲突解除，本 wrapper 仍不把它
  加回安装集，见「已移除插件」一节；
- 对三个 bundle 的 `cordis.patch.yml` 手动挂载——它们都通过自身的
  bundle patch 挂载；
- 对上游发布包内容的任何修改。

## 已移除插件（dsh-model-capabilities / dsh-task-board / dsh-session-archive / dsh-plugin-manager）

`dsh-model-capabilities`（`@linxin666/dsh-client-ui-model-capabilities`）曾由本
wrapper 安装，提供 Models 设置页的「模型能力」扩展区与提供方禁用存档。移除原因：
官方 Models 页已原生声明逐模型 Input types（Text / Image），插件剩余的唯一独有能力
是提供方禁用存档与一键恢复；保留它会与官方页面在同一个 `llm-pi-ai` 命名空间上叠加
写入。移除做了三件事（完整流程见 skill `dsh-plugin-uninstall`）：

1. `install.mjs` 去掉该包的 `installNpmPlugin` 块与文档条目；
2. profile 卸载：`dsh plugin --profile web remove @linxin666/dsh-client-ui-model-capabilities`，
   移出依赖、`node_modules` 与 `dsh.profile.bundles` 条目（desktop profile 由
   `npm run build:desktop` 以新安装集重建，无需单独卸载）；
3. `.dsh` 运行期残留清理：`.dsh/gui/npm-installs.json` 里的包名；
   `.dsh/profiles/web/pnpm-workspace.yaml` 里该包触发过的 `minimumReleaseAgeExclude`
   条目。

推理档位声明仍可在 profile 的 `cordis.patch.yml` 里手写 `reasoningEfforts`（既有配置已声明，行为不变）。

`dsh-plugin-manager`（`@linxin666/dsh-client-ui-plugin-manager`）不由本 wrapper
安装：官方 `@deepseek-ai/dsh-web-app` bundle 自带 `ui-plugin-manager` loader 行，而
v0.4.4 及以前该包 bundle patch 写入的 id 与之相同。重复 id 不再是启动错误（loader 按
id 复用 Entry、后写者生效），但同 id 覆盖会连带抹掉官方 Plugins 页座位，而上游包正是
把 `plugins.detail.section` 块加进该页，覆盖即摘掉它自己的 UI 所依赖的页面。v0.4.5
起上游改用自有 id `ui-plugin-manager-update-check`，冲突解除、该包重新可安装；本
wrapper 仍不安装它，因为那是独立的组合决策。官方插件管理器（侧边栏 Plugins 页 +
pluginManager 服务）继续可用，上游包的 `family-plugins` 设置 Tab（冲突对账 / 失败修复
会话等）不在安装范围内。若日后要恢复，可按该包自身的 bundle 层安装（完整流程见
skill `dsh-plugin-uninstall`）。

`dsh-task-board`（`@linxin666/dsh-client-ui-task-board`）与
`dsh-session-archive`（`@linxin666/dsh-session-archive`）曾由 dsh-web-ui 全家桶随
版本安装进 web profile，现均已从本工程移除：wrapper 不再安装，profile 也已卸载。
移除动作做了三件事（完整流程见 skill `dsh-plugin-uninstall`）：

1. profile 卸载：
   `dsh plugin --profile web remove <package>`，移出依赖、`node_modules` 与
   `dsh.profile.bundles` 条目；
2. `.dsh` 运行期残留清理：`.dsh/gui/npm-installs.json` 里的包名、
   `.dsh/settings.yaml` 的 `task-board` / `dsh-session-archive` 段（如有）、
   `.dsh/task-board/`（账本与调度器状态）与 `.dsh/dsh-session-archive/`
   （state.json）；
3. 本 wrapper 的 `install.mjs` 与 `README.md` 去掉 session-archive 条目，避免
   下次 `npm run install:plugins` 把它装回来。

## 运行方式

### 由 dsh-gui 构建自动执行

`npm run build` / `npm run setup` / `npm run install:plugins` 会按目录名顺序
执行 `plugins/*/install.mjs`，其中包含本脚本。构建输出形如：

```text
--- E:\Git\dsh-gui\plugins\dsh-web-ui\install.mjs

==> install plugin 'dsh-web-ui-settings' (@linxin666/dsh-client-ui-web-ui-settings@<latest> from npm)
  ...
installed plugin 'dsh-web-ui-settings' into E:\Git\dsh-gui\.dsh\profiles\web

==> install plugin 'dsh-skill-explorer' (@linxin666/dsh-client-ui-skill-explorer@<latest> from npm)
  ...
installed plugin 'dsh-skill-explorer' into E:\Git\dsh-gui\.dsh\profiles\web

==> install plugin 'dsh-usage' (@linxin666/dsh-usage@<latest> from npm)
  ...
installed plugin 'dsh-usage' into E:\Git\dsh-gui\.dsh\profiles\web
```

### 手动执行

```powershell
node plugins/dsh-web-ui/install.mjs
```

## 幂等性

`dsh plugin add <pkg>@<latest>`（npm，精确版本）可重复执行；bundle 层挂载由受管
安装器 reconcile 保证幂等，`installNpmPlugin` 在已装同一版本时跳过安装。

## 更新源

无需改动仓库：重跑安装即可装入 registry 当前 latest。

```powershell
node plugins/dsh-web-ui/install.mjs
```
