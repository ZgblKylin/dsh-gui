# plugins/dsh-opencode-go

[Duskriver/dsh-opencode-go](https://github.com/Duskriver/dsh-opencode-go)（npm 包名
`dsh-opencode-go`）的 wrapper：DeepSeek Harness 的 **OpenCode Go** 模型提供方插件，
带设置页与侧栏控制台，提供账号池、额度与历史用量看板、模型目录和输入栏用量胶囊。

来源形态：**npm 发布包**。安装走 `installNpmPlugin`，spec 为
`dsh-opencode-go@latest`：共享流水线把该 tag 解析成 registry 上最新一个已过
release-age 窗口的精确版本再安装，已装同一版本时跳过；仓库内不保留源码检出，也
不维护版本号，发布包自带预构建的 `lib/index.js` 与 `lib/client.js`。

## 目录

```text
plugins/dsh-opencode-go/
├─ install.mjs   # npm 安装（registry latest，bundle 自挂载）
└─ README.md     # 本说明
```

## 安装与挂载

```powershell
# 仓库根目录；DSH_HOME 默认是运行时根的 .dsh
node plugins/dsh-opencode-go/install.mjs
```

`DSH_PLUGIN_PROFILE` 选择 profile（默认 `web`，桌面构建传 `desktop`）。整个插件组
走 `npm run install:plugins` / `npm run build`，按目录名字典序执行；脚本也接受显式
`DSH_HOME` 覆盖，不会写系统全局位置。

包声明 `dsh.bundle.patch`（`cordis.patch.yml` 插入 entry id `opencode-go`、name
`dsh-opencode-go`），`dsh plugin add` 会把它 reconcile 进 `dsh.profile.bundles`，由
bundle 层自己挂载；wrapper **不写** `cordis.patch.yml` insert（手写会双挂载）。

## 兼容性

当前窗口选中的 0.7.15（registry latest 0.7.16 仍在 24h 窗口内，两者 `engines.dsh`
相同）的 `engines.dsh` 为 `>=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0`，接纳
本仓库 pin 的 harness `dsh-v0.4.1-alpha.1`，不需要 `exempt`；`engines.node` 为
`^22.19.0 || >=24.0.0`，与
harness 的 Node 区间相容。残余风险：0.7.15 的 `@deepseek-ai/cordis` peer 仍为
`~4.2.0 || ~4.2.2-alpha.3`、`@deepseek-ai/schemastery` 仍为旧区间（0.7.16 才加入
`~4.3.1-alpha.1` / `~0.4.1-alpha.1`），这两条非 dsh peer 不进准入闸门。安装期准入闸门只读 `engines.dsh`。插件使用 harness 的
公开 manifest 约定（`dsh.bundle`、`dsh.client`）与 Cordis 服务，与 dsh-gui 无耦合，
可在只装 `deepseek-harness` 的环境直接 `dsh plugin add dsh-opencode-go` 加载。

## 更新

1. 重跑 `node plugins/dsh-opencode-go/install.mjs` 或执行下一次构建：安装时解析
   registry 的 latest，与已装版本不同才重新安装；窗口内刚发布的版本会先跳过，
   窗口过后再次运行即升级。
2. 重启 dsh-gui / harness 生效。

上游更新日志与常见问题见发布包内的 `README.md` 与上游仓库。

## 使用与配置

首次使用在 **设置 → OpenCode Go → 账号** 添加账号和 API Key，然后在模型选择器里
选用 OpenCode Go 的模型。侧边栏控制台、额度胶囊、主题与传输协议（WebSocket / HTTP）
等选项都在插件自己的设置页或控制台里；详细说明以上游 README 为准。此 wrapper 不写
额外配置，也不注入默认账号。

## 验证

```powershell
# 仓库根目录；运行时根是它的父目录
$env:DSH_HOME = (Split-Path (Get-Location) -Parent) + '\.dsh'
(Get-Content ..\.dsh\profiles\web\package.json -Raw | ConvertFrom-Json).dsh.profile.bundles
node ..\.harness\node_modules\@deepseek-ai\dsh\lib\bin.js --profile web --dump-config
```

安装后 profile 的依赖里应有 `dsh-opencode-go`、`dsh.profile.bundles` 含
`dsh-opencode-go`，组合输出含 entry `opencode-go` 且无重复 id / 加载错误。重启
dsh-gui 或 harness 后，**设置** 页出现 **OpenCode Go** 分区。

## 卸载

```powershell
$env:DSH_HOME = (Split-Path (Get-Location) -Parent) + '\.dsh'
node ..\.harness\node_modules\@deepseek-ai\dsh\lib\bin.js plugin --profile web remove dsh-opencode-go
```

已保存的账号与凭据不会随卸载自动清除；彻底移除（wrapper 目录、`.dsh` 残留）按
`dsh-plugin-uninstall` skill 的清单执行。
