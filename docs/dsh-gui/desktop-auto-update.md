# Desktop 端的自动更新插件（dsh-auto-update）

## 用途与边界

`dsh-auto-update` 把外壳（Tauri）原有的「检查更新 / 更新 / 更新日志 / AI 更新」搬到 desktop 应用内，检测两类行：dsh-gui 仓库本体与不在 `plugins/` 下的 submodule 相对远端默认分支的落后情况（git 行），以及 `plugins/` 安装脚本中每个 npm 插件的当前版本（脚本 pin，或 `@latest` 行在当前 profile 的已装版本）与 registry 最新版本（npm 行）。client 半在标题栏画入口按钮与对话框，并可就地执行更新：git 行检出目标 revision，npm 行重新执行安装脚本（精确 pin 行先把 pin 改到目标版本）并重装该插件。

它只装在 desktop profile（`plugins/auto-update/install.mjs` 在 `DSH_PLUGIN_PROFILE !== 'desktop'` 时只打印 skip 并退出 0），web profile 的组合与外壳的更新对话框都不受影响；两套更新 UI 在此期间并存，外壳侧同样按两类行检测与更新，行为见 [update-check.md](update-check.md) 与 [update-changelog.md](update-changelog.md)。

当前范围是「检测 + 对话框 + 就地更新」：git 行更新只完成 git 层，npm 行更新改写仓库安装脚本并重装插件，都不做分离式更新器、自动重启与待更新计划文件。检测策略、每行 npm 发布状态与更新日志的 AI 摘要已对标外壳已有功能（v2，2026-10-07）；检测调度（并行、单飞、npm 熔断与启动后台检查）及其实测耗时归因见下文（v3）；npm 插件行见 [2026-11-01-npm-plugin-update-check.md](2026-11-01-npm-plugin-update-check.md)。

## 入口位置

入口是标题栏**最右侧、窗口按键之前**的一个按钮（文案「更新」，`title`/`aria-label` 为「检查更新」），不是官方「应用」菜单旁的注入点——该菜单由 desktop preload 创建，插件没有注入位置（结论见 [2026-10-05-desktop-auto-update.md](2026-10-05-desktop-auto-update.md) 的「两个硬约束」）。

定位方式是 `position: fixed; top: 0; height: var(--dsh-windows-titlebar-height, 40px); right: var(--dsh-auto-update-controls-width, 138px)`，并设 `-webkit-app-region: no-drag`；右侧预留宽度默认 138px，可通过该 CSS 变量覆盖，插件不在 `:root` 声明它、样式足迹只落在自己的 `[data-dsh-auto-update-*]` 选择器上，Windows 实测不覆盖最小化/最大化/关闭三个按键。

`z-index` 取 2147483001，与 desktop-tabs 标签条同层、低于外壳强制提示层 2147483647；`notifyCount > 0` 时按钮上显示一个小圆点角标。角标在页面挂载时做一次后台检查填充：先问 `?mode=cached`，命中就只填角标、不发任何网络请求，未命中才跑 `mode=check`（不轮询；失败时入口仍可用，原因在打开对话框时显示）。

client 半只在 `window.dshDesktop?.protocolVersion === 1` 存在时挂载，`dsh web` 页面保持完全惰性；所有 DOM 与 `<style>` 由 effect disposer 回收，重复挂载先清理旧实例。

## 行来源

- **git 行**：仓库根，以及 `.gitmodules` 中的子模块（当前为 `deepseek-harness`、`src-tauri/whale-icon` 与 `global_template.agents/docs/awesome-design-md`）。
- **npm 行**：扫描 `plugins/**/*.mjs`，只处理调用了 `installNpmPlugin(` 的安装脚本；先剥离注释，再提取 `<包名>@<三段版本>` 精确 pin 或 `<包名>@latest` 跟踪目标。每个包一行，id 为 `npm:<packageName>`：精确 pin 行的 `current` 为脚本中的 pin，`@latest` 行的 `current` 为当前 profile（`<DSH_HOME>/profiles/<DSH_PROFILE，缺省 desktop>`）的 `node_modules/<包名>/package.json` 里的已装版本，未安装为「未安装」；`latest` 为 registry 最新版本。`@deepseek-ai/dsh*` 官方包不产生行（随 deepseek-harness 行整体升级），构造不出字面量 spec 的 wrapper 不产生行（写法约定见 `plugins/README.md`）。
- 行顺序：git 行在前（根行最前），npm 行按安装脚本路径、包名排序。

## 对话框

点击入口打开模态浮层（半透明遮罩 + 居中卡片），Esc 与遮罩点击关闭，关闭后入口恢复可点；打开顺序对齐外壳的 `openUpdateDialogWithBestState`：client 模块级缓存存在时立即渲染（不画骨架），否则先问 host 的 `?mode=cached`，有结果就渲染，两处都没有才 `?mode=local` 画骨架、再 `?mode=check` 拉完整结果，避免首屏空白。

已有缓存时按外壳同款规则决定是否重查：`hasUpdates === true` 时打开对话框不发任何检查请求；`hasUpdates === false` 时打开对话框发一次静默后台重查（不阻塞渲染、不出骨架，完成后就地刷新）；「检查更新」按钮始终执行 `mode=check`，是唯一的用户主动刷新入口（受 host 单飞约束），完成后就地刷新列表、角标与「上次检查」行并更新两处缓存。页面重新加载会丢 client 缓存，但同一宿主进程的 host 缓存仍在，重开对话框仍立即有内容、无需等网络检测；应用启动后的检查在后台进行，因此打开对话框与重新加载都直接命中缓存、不再等网络。

卡片内容对齐外壳的 `renderUpdateDialog`：头部是标题「自动更新」、上次检查时间与耗时、「检查更新」按钮与关闭「✕」；顶部提供「全部更新」与「AI 更新全部」。

git 行展示模块名（有 `releaseUrl` 时为外链，指向 GitHub Releases 列表页）、`当前 → 最新`、tag/commit 目标选择（`latestTagStale` 时 tag 项禁用并回退最新提交）、状态与错误，以及行内「更新」「更新日志」「AI 更新」。行内的 npm 提示与外壳逐字一致：该行 `npm.error` 存在时显示 `npm 版本核对失败：{error}（不影响 git 更新检测）`；否则当 `npm.complete !== true` 时显示 `⚠ 上游 npm 尚未发布 {latestTag 或「新 tag」} 对应版本：{missing 以「、」连接，空则「部分包」}（{npm 最新 <latest 去重后以 " / " 连接>}，无 latest 值时为「npm 状态未知」）。本行更新只移动源码 checkout，已安装插件需等 npm 发布后重新执行插件安装。`

npm 行展示包名（有 `releaseUrl` 时为外链，指向该包 GitHub Releases 列表页）、`当前 → 最新`（精确 pin 行为脚本 pin，`@latest` 行为已装版本，未安装时显示 `未安装 → 最新`）、状态与错误；不渲染 tag/commit 目标选择（没有 revision 可移动）。落后时动作是「更新日志」「更新」（重新执行安装脚本；精确 pin 行先把 pin 改到目标版本）与「AI 更新」；更新日志按当前版本与 registry 最新版本筛选 GitHub Release 说明（见下文「更新日志」），不走 AI。已是最新时显示「已是最新」与禁用的更新按钮，检查失败的行显示行内错误与「不可检查」。

「更新」逐行追加 host 的 NDJSON 日志到卡片内的日志区，结束时刷新状态，全过程禁用重复提交；所有网络失败（路由 404/500、断网）在对话框内以可读文案呈现，不抛未捕获异常。

对话框内常驻一条警示，同时说明两类更新：`git 行更新以 git reset --hard 检出目标版本：所选工程中未提交的改动会被丢弃（未跟踪文件保留）。插件更新会重新执行安装脚本并重装该插件（固定精确版本的脚本会先把 pin 改到目标版本；当前 profile 就地生效，新设备重新部署也会装到同一版本）。` 它位于可滚动行区之外、构建提示之上，始终可见；行内「更新」与顶部「全部更新」的 tooltip 按行类型带对应提示。

## Host 路由

路由前缀 `/auto-update`，用 `ctx.webServer.register({ kind: 'exact', ... })` 逐条注册，`apply` 的 `inject` 为 `['webServer']`；与 desktop-tabs 相同的两道门：`ctx.webServer.host !== '127.0.0.1'` 时拒绝启动并写日志，每条路由做 same-origin 校验（`sec-fetch-site: cross-site` 拒绝；无 `origin` 放行；有 `origin` 时 host 必须等于 `host` 头）。

响应一律 `cache-control: no-store`，请求体上限 256 KiB（超出返回 413），方法不符返回 405。

### `GET /auto-update/api/status`

查询参数 `mode=local|check|cached`，默认 `check`。

- `mode=local`：只读本地信息，不发网络请求（git 行 `latest` 为「检查中…」；npm 行 `current` 为脚本 pin、`latest` 为「检查中…」；每行 `checking: true`、`checkedAt: null`），既不读也不写检测缓存。
- `mode=check`：先按 `.gitmodules` 自愈子模块远端，然后在顶层执行**一次** `git fetch --prune --recurse-submodules -j 8 origin`（`-j 8` 让 git 并行拉取子模块；若该 git 不认此参数，去掉 `-j 8` 原样重试一次）。随后 git 行只用本地命令比较（`rev-parse` / `describe --tags` / `merge-base --is-ancestor` / `rev-list --count`），不再逐行 fetch。递归 fetch 非零退出不算整体失败：记录错误摘要，仅对本地仍缺少 `origin/<默认分支>` ref 的行退化为该行单独 `git fetch --prune origin`（该次失败即该行 `error`）。npm 行的探测与 git 工作重叠启动：先解析安装脚本得到 pin，再对每个包请求 registry。完成的 status（含部分失败）存入 host 模块级缓存。
- `mode=cached`：有缓存返回 `200` + 该 status，无缓存返回 `204`（无 body），不触碰 git、也不需要解析仓库根。

`mode=check` 单飞：host 用模块级 in-flight Promise 表示「正在跑的 check」，并发到达的请求共享同一次运行与同一份结果（不重复 fetch、不重复 npm 查询），运行结束即释放；`mode=cached` 与 `mode=local` 不参与单飞、也不被阻塞，运行期间再次请求等价于等待同一结果而不是报错。

远端默认分支解析保持外壳的优先级：先 `git ls-remote --symref origin HEAD`，失败才回退本地 `refs/remotes/origin/HEAD`。这个取舍是拿每行一次轻量网络往返换正确性——本地 symref 可能陈旧并指向已改名的分支，宁可多问一次远端也不把整行检到错误分支上。

该解析不依赖 fetch 结果，因此对每个「目录存在、是 git 仓库且有 origin」的行与顶层递归 fetch **同时**发起；随后的逐行本地比较也按行并行。两处并发都有界（≤8），并发只改变调度：git 行始终按 `.gitmodules` 顺序、顶层在前，npm 行按安装脚本路径与包名排序，各字段与串行实现逐字段一致。

200 响应的行字段（camelCase，`undefined`/`null` 省略）：`id`（顶层固定 `dsh-gui`，子模块用 `.gitmodules` 的 name，npm 行为 `npm:<packageName>`）、`kind`（npm 行显式 `npm`；git 行省略，旧宿主行同样没有该字段）、`name`（子包 `package.json` name，npm 行为包名，缺失回退 `id`）、`path`（git 行为相对仓库根 POSIX 路径、顶层为空串；npm 行为安装脚本路径）、`packageName` 与 `installScript`（仅 npm 行）、`current`（git 行为精确 tag 否则 short sha，不可读时 `unknown`；npm 行为脚本中的 pin）、`latest`（git 行为远端默认分支上的版本，local 模式为「检查中…」，无法检查的行为 `—`；npm 行为 registry 最新版本，local 模式为「检查中…」，探测失败为 `—`）、`latestTag`、`latestTagStale`（仅 git 行）、`announce`（计入角标；git 行 tag 上无更新 tag 的仅提交更新为 false，npm 行等于 `behind`）、`behind`、`checking`、`error`、`releaseUrl`（git 行为仓库的 GitHub Releases 列表页；npm 行为包仓库的 Releases 列表页）、可选 `npm`（仅 git 行，见下）。

顶层字段：`projects`、`hasUpdates`、`updateCount`（behind 的行数，两类行都计）、`notifyCount`（behind && announce 的行数）、`allChecked`（反映 git 行完整性：git 行有 error 即 false；npm 行的 registry 失败只写该行 `error`，不改变该字段）、`checkedAt`（unix 秒，local 模式为 null）、`durationMs`、`root`、`buildCommand`（`npm run build:desktop`，对话框底部文案取自它）。

git 行的 `npm` 发布状态（对齐外壳的 `NpmUpdateInfo`）：字段为 `{packages, latest, missing, complete, error?}`；仅当该行 `behind && latestTag !== undefined && !latestTagStale` 且该工程的 npm 包集合非空时出现，否则响应里没有该字段、client 不渲染任何 npm 文案。包集合取 `<DSH_HOME>/gui/npm-installs.json`（缺失/损坏视为空集）与该工程清单名（根 `package.json` + `apps/**` + `packages/**` 递归采集，跳过 `node_modules`/`.git`/`target`/`dist` 与点目录）的交集，命中顺序即 `packages`。registry 查询 `https://registry.npmjs.org/<encodeURIComponent(name)>`，请求头 `accept: application/vnd.npm.install-v1+json`、`user-agent: dsh-gui-update-check`，单请求 15s 超时；所有行的探测属于同一个阶段、跨行有界并发（≤8），且首个探测先单独发起（registry 不可达时只消耗一次尝试），它正常返回后其余探测才入池。目标版本是 tag 去掉前缀 `v`；`latest` 取 `dist-tags.latest`，`missing` 为 `versions` 中不含目标版本的包，`complete = missing.length === 0 && error === undefined`。

该阶段带传输层熔断与整体预算：首个**传输层**失败（连接/超时/DNS）立即熔断，其余尚未完成的探测不再等待并统一复用该错误文案；非 2xx（`HTTP <status>`）与不可解析 body 是 registry 的答复，不熔断。整个 npm 阶段预算 10s，超时按 `npm.error` 记录（`npm 版本核对超时（10 秒预算）`），被预算中止的探测也记该文案。npm 的任何结果只写进 `npm.error`，不使该行失败，也不影响 git 行状态与 `allChecked`。

npm 行的 registry 探测是独立阶段（`src/npm.ts` 的 `npmPackageLatest`）：每个包请求 `<registry>/<name>/latest`，`accept: application/json`——该端点不接受 abbreviated 类型（会返回 406），完整响应同时给出 `version` 与 `repository`；`repository` 解析成 GitHub 仓库后拼出该行的 `releaseUrl`。同样有界并发（≤8）、首个探测先单独发起、首个传输层失败熔断、整体 10s 预算与 15s 单请求超时；非 2xx 与不可解析 body 只记该包错误。**发布窗口**：latest 的版本若还在 pnpm 的 `minimumReleaseAge` 窗口内，装上会被后续 pnpm 命令拒绝，因此已装版本低于 latest 时会再请求一次完整 packument，取「发布时间已过窗口（`DSH_PLUGIN_MIN_AGE_HOURS`，缺省 24）、且不高于 `dist-tags.latest`」的最高版本作为目标；已装版本已不低于 latest 时不发这次请求；packument 失败或窗口内无可用版本时退回 latest。行的 `behind = semver.gt(latest, current)`，`current` 为脚本 pin 或 `@latest` 行在当前 profile 的已装版本，未安装时按可更新处理；版本比较由 `src/version.ts` 完成（release 高于其 prerelease，非法版本不报更新）。失败行只写 `error`（`latest: "—"`、`behind: false`），不阻塞 git 行。

desktop 侧由 host 半的 Node 直接 `fetch` registry（`src/npm.ts`），不再像外壳那样写出一次性 node 脚本再以文件重定向 stdio 启动；git 行的包集合、请求参数与判定语义与外壳一致，差异只在实现载体。

### `POST /auto-update/api/update`

请求体 `{ "targets": [{ "id": "dsh-gui", "mode": "tag" | "commit" }] }`；响应 `200`、`content-type: application/x-ndjson`，逐行 JSON：`begin` → 若干 `log` → 每目标一条 `target`（`ok` 与 `detail`/`error`）→ `end`（`ok` 为所有行是否全部成功，附 `buildCommand`）。

`begin` 按请求顺序列出全部 id；执行按单元进行：每个 git 行一个单元，`kind === 'npm'` 的行按 `installScript` 合并为一个单元，单元按首个 target 在请求中的位置排序。同一脚本的 `target` 事件在组完成后按组内请求顺序相邻发出，因此请求把 git 行夹在同一脚本的两行之间时，流里会出现组内相邻（client 按追加方式消费日志，顺序只影响可读性）。

npm 行忽略 `mode`（client 固定传 `commit`）。组内流程：重新扫描安装脚本确认每行仍在（包消失或脚本变化 → 该行单独失败并提示重新打开对话框）；对组内每行查询 registry 中窗口内可安装的版本（失败只标记该行）；当前版本（脚本 pin，或 `@latest` 行在当前 profile 的已装版本）已是最新的行单独返回「已是最新」、不参与更新；其余行里，精确 pin 行一次性改写 pin（读一次原文作备份，任一 pin 无法替换则整组不写盘），`@latest` 行不改写脚本，然后只 spawn 一次安装脚本（`node <script>`，cwd 为仓库根，继承 `DSH_HOME`，设 `DSH_PLUGIN_PROFILE=<当前 profile>` 与 `DSH_PLUGIN_MIN_AGE=0`——后者只对精确 pin 行有意义，`@latest` 行由安装脚本按发布窗口挑选可安装版本），stdout/stderr 逐行作为 `log` 事件回显。desktop 是桌面应用的保留 profile，host 半从应用自带的 CLI（`<应用>/resources/runtime/cli/bin/dsh[.cmd]`）解析载体并以 `DSH_PLUGIN_DSH_CLI` 传给安装脚本，解析不到该 CLI 时该行失败并提示设置该变量。成功 → 组内每个已更新行各自 `target ok`；脚本失败或超时（10 分钟）→ 改写过的脚本写回备份，组内这些行各自返回同一失败原因。npm 行最多只写目标安装脚本这一个文件，`git clean` 从不执行。

单行失败只写 `{"type":"target","id":…,"ok":false,"error":"…"}` 并继续下一行；请求体非法 400、无可用目标 409、无法解析仓库根 500，这三类在开始流式输出之前返回 JSON 错误 `{ "error": string }`。

### `GET /auto-update/api/changelog`

git 行与 npm 插件行都使用。查询参数 `id=<projectId>` 与 `mode=<tag|commit>`（`mode` 对 npm 行无意义，client 固定传 `commit`）；git 行的 200 响应含 `id`、`name`、`from`（本地当前版本）、`to`（更新目标版本）、`target`（tag 名或 `origin/<branch>`）、`targetKind`、可选的 `release`（`tag`/`name`/`url`/`body`）、`commits`（`sha`/`subject`/`author`/`date`）、`count`、`diffstat`、`truncated` 与 `error`（仅用于本地 git 失败；此时 `from`/`to`/`target` 与 `release` 一并省略）。

提交列表来自 `git log --no-merges --date=short --pretty=%h%x09%s%x09%an%x09%ad from..to`，上限 400 条、单条 subject 200 字符；`count` 来自 `git rev-list --count from..to`（含 merge 提交、不受 400 条上限约束，无可用更新时为 0），`diffstat` 是 `git diff --stat --no-color from..to` 的原文（上限 3000 字符**含**截断标记 `…（已截断）`，无可用更新时为空串）；两者供 client 的 AI 摘要使用。无可用更新（远端与本地相同、或该行有 error）时返回 200 且 `commits: []`、`count: 0`、`diffstat: ""`，由 client 显示「无可展示的更新日志」。

npm 插件行（`id` 为 `npm:<packageName>`）不读 git：host 重新扫描安装脚本得到当前版本（精确 pin，或 `@latest` 行在当前 profile 的已装版本；未安装时返回可读错误），向 registry 查询最新版本与仓库，抓取该包 GitHub 仓库的 Release 列表（`/repos/<owner>/<repo>/releases?per_page=100&page=<n>`，最多 3 页，单请求 45s 超时），筛出 `(current, latest]` 版本、按发布时间倒序。200 响应的 `kind` 为 `npm`、`from` 为当前版本、`to` 为 registry 最新版、`targetKind` 为 `npm`，附 `releases`（`tag` / `name` / `url` / `publishedAt` / `body`）与 `releaseUrl`（Releases 列表页），`commits` 为空、`count` 为 0、`diffstat` 为空串。区间内没有 Release、包未声明 GitHub 仓库、仓库不在 GitHub、包尚未安装或抓取失败时仍返回 200，并在 `error` 里给可读提示；client 不调用 AI 汇总。

## 检测耗时（实测背景）

v3 的并行与熔断来自一次实机测量：单次 `mode=check` 曾耗时 192.4 s，其中顶层递归 fetch 77.3 s（加 `-j 8` 后降到 45.1 s）、每行 `git ls-remote --symref` 串行 2–12 s/行（抽样 7 行合计约 46 s）、registry 不可达时 npm 探测每包 10 s 连接超时且逐行串行（7 行约 70 s）；逐行串行工作合计约 116 s。另一次本机测量为顶层 fetch 140.6 s、`mode=local` 27.3 s、`mode=check` 319.5 s，说明 fetch 与网络本身占了大头。这些数字是上述调度的由来，不是固定指标。

因此当前实现把插件可控的部分压下来：fetch 带 `-j 8`、每行远端分支解析与顶层 fetch 并发、逐行比较并行、npm 收进跨行并发阶段并在首个传输失败时熔断、`mode=check` 单飞（启动角标探测与打开对话框不再各跑一次 fetch）。npm 插件行的脚本扫描是本地读文件，registry 探测与 git 工作重叠并在同一个 10s 预算内收敛；当前 12 个 npm 包的实测 `mode=check` 约 14 s，其中顶层递归 fetch 占主要部分。fetch 本身的耗时仍取决于网络与子模块数量。

## 更新执行范围

顶层 `dsh-gui` 行：`git fetch --prune origin` → `reset --hard` 到目标（`mode=tag` 取 `origin/<默认分支>` 上最新 tag，`mode=commit` 取 `origin/<默认分支>`）→ `git submodule update --init --recursive`。

git 子模块行：只在该子模块目录内 `git fetch --prune origin` + `reset --hard`（同样两种 mode），不做递归同步。

顶层行执行前先做与检测相同的子模块远端自愈（`.gitmodules` 是权威；只改写本地路径形式的远端覆盖项，远端形式保持不动，细节见 [update-check.md](update-check.md) 的「子模块远端的路径自愈」）；检测（`mode=check`）每次都做同样的自愈。实现绝不执行 `git clean`，绝不触碰目标以外的仓库，绝不改动工作区以外路径。

npm 行：重新扫描安装脚本定位 pin → 查询 registry 最新版 → 一次性改写该脚本中要更新的 spec（备份原文）→ 执行该安装脚本完成重装 → 成功时保留新 pin，失败或超时（10 分钟）写回原文。同一脚本的多行在批量更新时合并执行，只重装一次。

## 更新后的流程

git 行更新只完成 git 层：desktop 应用是运行时根下已解包好的产物，代码更新后必须重新构建才会生效。npm 行更新把安装脚本改写并把新版本装进当前 profile，重启 Desktop 应用后生效；重建 desktop 应用产物不是必需步骤。

对话框底部提示按行类型说明：git 行需要按 host 返回的 `buildCommand`（`npm run build:desktop`）重新构建并重启；npm 行重装到当前 profile 后重启即可，需要重建产物时再执行 `buildCommand`。`buildCommand` 缺失时降级为「更新只完成 git 层：完成后需要按仓库说明重新构建 Desktop 应用并重启，改动才会生效」。

`npm run desktop` 启动应用时注入的 `DSH_GUI_ROOT`（见下节）只影响插件解析仓库根，不改变构建流程；`npm run build:desktop` 的步骤与旗标见 [desktop-app.md](desktop-app.md)。

## 仓库根解析

host 半的 `resolveGuiRoot()` 依次尝试，第一个通过校验的获胜：`DSH_GUI_ROOT`（非空且目录存在）→ `dirname(DSH_HOME)` 下的 `dsh-gui/`（嵌套布局约定，需含 `.git`）→ `dirname(DSH_HOME)` 自身（单目录布局，需含 `.git`）；全部失败即抛错，路由返回 500 且消息提示设置 `DSH_GUI_ROOT`。

`DSH_HOME` 取 `process.env.DSH_HOME`，未设置时用 harness 惯例（`<runtime-root>/.dsh`），不猜运行时根以外的位置。

`scripts/desktop.mjs` 的 `runDesktop()` 在启动应用时注入 `DSH_HOME` 与 `DSH_GUI_ROOT: ROOT`，使第一条在真实启动下始终命中；这与外壳给后端注入 `DSH_GUI_ROOT` 的做法一致（见 [nested-clone-layout.md](nested-clone-layout.md) 的「两个根」）。

git 行清单来自仓库根 `.gitmodules`（路径以 `plugins/` 开头的条目被过滤），id 用 submodule name，path 用相对仓库根的 POSIX 路径；顶层行 id 固定 `dsh-gui`。npm 行清单来自 `plugins/` 下的安装脚本，id 为 `npm:<packageName>`，`installScript` 为相对仓库根的 POSIX 路径。

## 更新日志

git 行只要落后于远端、npm 插件行落后于 registry 最新版本时，都有「更新日志」按钮。git 行的 `targetKind=tag`、origin 解析为 GitHub `owner/repo` 且取到说明时，优先渲染该 Release 的标题与正文（`https://api.github.com/repos/<owner>/<repo>/releases/tags/<tag>`，匿名、45s 超时、`Accept: application/vnd.github+json`），标题旁的链接指向该 tag 的 `/releases/tag/<tag>` 子页面，且**不**调用 AI；Release 取不到不算错误，改走下一段的 AI 汇总；无可用更新或该行有 error 时显示「无可展示的更新日志」，行内模块名链接仍是仓库的 Releases 列表页。

没有 Release 说明时（tag 取不到 release，或目标是提交）改由 dsh AI 汇总：client 按 `src-tauri/src/changelog.rs` 的 `build_prompt` 语义构造提示词（角色行、`仓库「{name}」（{id}）即将从 {from} 更新到 {to}（{label}）`、输出要求、`提交列表（hash|作者|日期|主题）` 与 `变更统计（diff --stat）` 两段），`POST /dsh-gui-api/changelog`（body `{ prompt }`，即已装在 desktop profile 的 `dsh-ai-update` 的 raw-LLM 路由，不建 Agent/Session）并把响应的 `text` 作为 Markdown 正文渲染。

npm 插件行走独立分支，不调用 AI：host 按安装脚本 pin 与 registry 最新版本抓取该包 GitHub 仓库的 Release 列表，筛出 `(pin, latest]` 版本并按发布时间倒序，client 逐节渲染 `tag · 名称`、发布时间与正文；副标题为 `当前 <pin> → 最新 <latest>（npm 插件；GitHub Release 说明，最新在上）`。区间内没有任何 Release 时显示「未找到 <pin> 到 <latest> 之间的 GitHub Release 说明。」并给出 Releases 列表页；包未声明 GitHub 仓库、仓库不在 GitHub 或请求失败时显示「更新日志获取失败：<原因>」。标题链接用该包仓库的 Releases 列表页，不用 `/releases/tag/<tag>` 子页面。

AI 汇总成功时副标题为 `由 dsh AI 汇总 · N 条提交 · {from} → {to}`，`N` 取 host 的 `count`（旧宿主没有该字段时才回退 `commits.length`）；加载文案与外壳一致，先 `正在获取更新日志…（tag 目标优先读取 GitHub Release 说明；否则由 dsh AI 汇总提交变更）`，15s 后改为 `正在调用 dsh AI 汇总提交变更，可能需要几分钟…`。路由不可用、超时（`dsh-ai-update` 路由自身 300s 后回 504，client 在 310s 处兜底）或返回错误时显示 `AI 汇总失败：{原因}` 并回退渲染 `commits` 列表，内容不丢；提示词超过路由 20000 字符上限时按提交条数从尾部截断（保持与 host 的 400 条/200 字符上限一致，正常不会触发）。

测试钩子：环境变量 `DSH_AUTO_UPDATE_GITHUB_API_BASE` 覆盖 GitHub API 基址（默认 `https://api.github.com`），`DSH_AUTO_UPDATE_NPM_REGISTRY_BASE` 覆盖 npm registry 基址（默认 `https://registry.npmjs.org`），供 fixture 测试在无网络时覆盖 Release 与 npm 的请求路径。

## AI 更新

「AI 更新」与「AI 更新全部」不重写会话创建：client 半在顶层 `window` 派发 `{ type: 'dsh-gui:ai-update', version: 1, requestId, prompt }`（`window.postMessage(message, '*')`；desktop 页 `window.parent === window`，`dsh-ai-update` 的 `event.source !== window.parent` 校验自然通过），并监听 `dsh-gui:ai-update-result`（`version: 1`、`requestId` 匹配）作为回执，60s 无回执按超时处理并 toast。

可发起 AI 更新的行：顶层 `dsh-gui` 行不进入 AI 流程（行内按钮灰显，批量时也被过滤，顶层只走就地 git 更新）；git 行中当前正好停留在某个 tag、而远端只有更新的提交没有更新的 tag（`behind && announce === false`）的行同样灰显，提示改用「更新」；npm 行只要 `behind` 且无错误即可进入 AI 流程（它没有 tag 目标，tag 保留规则不适用）。

目标工作区选择与「智能体模式」（`ptc`）预设由 `dsh-ai-update` 承担（该插件已在 desktop profile 中，见 [update-check.md](update-check.md) 的「AI 更新的提示词与预设」）；提示词由 client 半的 `ai-prompt.ts` 生成，`/dsh-gui-update` skill 手势与验收门槛（先在验证 worktree `.staging/dsh-gui` 中验证——本仓库的 git worktree，检出工作分支 `staging/verify`，适配改动直接提交在该分支、无需审批；含 harness 时用 computer use 验证 GUI；报告并取得用户审批后再把工作分支合并回主分支实装）保留，构建命令统一写成 `npm run build:desktop`。git 行保持原提示词（含 harness 专用与合并提示词）；npm 行的提示词说明包名、安装脚本、当前版本与 registry 目标，精确 pin 行要求把安装脚本中的 `packageSpec` 改到目标版本，`@latest` 行要求重新执行安装脚本装入最新版、不改写版本号；两类都保证当前 profile 与重新部署的新设备装到同一版本。批量提示词按行类型分组。

## 明确不做的项

- 分离式更新器与自动重启：不生成独立更新器脚本、不等应用退出后自动执行；更新由用户在对话框内就地触发。
- `npm run build:desktop` 的自动执行：git 更新后由用户手动关闭应用并构建。
- 待更新计划文件：不写 `pending-updates.json`。
- npm 行的 AI 摘要：更新日志只渲染 GitHub Release 说明，不调用 AI 汇总。
- 修改官方代码：插件只用官方 slot/service 组合，不改 `deepseek-harness` 子模块。

## 已知限制

- 只装在 desktop profile；普通 `dsh web` 页面与 Tauri 外壳都不加载该插件，外壳侧更新入口仍是外壳自己的对话框，它同样检测两类行并对齐就地更新的语义（见 [update-check.md](update-check.md)）。
- git 行更新执行是 `reset --hard` 语义：所选工程未提交的改动会被丢弃（未跟踪文件保留），对话框不提供二次确认或暂存，仅以常驻警示与「更新」/「全部更新」的 tooltip 提示。
- 精确 pin 行的更新会改写仓库安装脚本，属于仓库文件写操作，不可用 git 回滚；执行前备份、脚本失败或超时写回原文，单飞执行避免并发。`@latest` 行不改写脚本。
- npm 行只解析安装脚本中的 `<包名>@<版本>` 与 `<包名>@latest` 字面量：从其他文件读取版本或用拼接构造 spec 的 wrapper 不产生行（写法约定见 `plugins/README.md`）。
- `@latest` 行的当前版本取自当前 profile 的 `node_modules`：包尚未安装（或被 `DSH_PLUGIN_SKIP` 屏蔽）时行显示「未安装」并按可更新处理。
- 同一包被两个安装脚本 pin 时行 id 重复，更新只落扫描顺序第一个脚本（当前仓库无此情况）。
- 安装脚本超时（10 分钟）只终止直接 node 子进程；wrapper 内部再 spawn 的 pnpm/dsh 孙进程可能残留。
- desktop profile 的 npm 行更新需要载体 CLI：host 半从应用自带的 CLI（`<应用>/resources/runtime/cli/bin/dsh[.cmd]`）解析，解析不到时该行失败并提示设置 `DSH_PLUGIN_DSH_CLI`，无法完成重装。
- npm 行的「更新」不经过 `.staging` 验证，与 git 行就地更新的定位一致；需要完整验证时走「AI 更新」。
- npm 行的更新日志依赖 Release tag 可解析为 semver，且要求版本区间内存在对应 Release；解析不出或没有 Release 时只给提示。
- 更新完成后需要重启 Desktop 应用才会加载新的插件版本；git 行另需重新构建，npm 行不需要重建应用产物。
- 需要仓库根的路由（status 的 local/check、changelog、update）在解析失败时返回 500，对话框只能给出「设置 `DSH_GUI_ROOT`」的可读错误；`mode=cached` 不解析仓库根，因此不受影响。
- 子模块远端自愈只改写本地路径形式的覆盖项，远端形式的覆盖（镜像、fork）保持原样，这类配置下检测可能失败。
- 更新日志的 Release 只取目标那一个 tag 的说明，不覆盖本次更新引入的全部 Release（外壳侧的多 Release 汇总见 [update-changelog.md](update-changelog.md)）。
- `diffstat` 的 3000 字符上限按**含**截断标记计算，截断后字段总长仍 ≤3000、正文部分相应更短；`count` 统计区间内全部提交（含 merge），可能大于 `commits` 列表条数（列表另有 400 条上限）。
- git 行的 npm 状态只在「有可用新 tag 且该工程有 npm 包」时出现，包集合来自 `<DSH_HOME>/gui/npm-installs.json`，从未跑过插件安装的环境查不到包、不会显示该提示。
- npm 阶段的 10s 预算是硬上限：registry 慢或不可达时最多等 10s，随后按超时/熔断文案记录，不逐包等满 15s。
- `mode=check` 单飞是进程级的：并发请求拿到同一份结果，运行期间仓库若有新变动需等下一次显式检查或下一次后台检查才会重新反映。
- 更新日志的 AI 摘要依赖 desktop profile 里的 `dsh-ai-update` 与运行中 harness 的 raw-LLM 通道；该路由缺失、超时或报错时只回退提交列表，不阻塞其它功能。
- 两处检测缓存都是进程内的：宿主进程重启即丢 host 缓存，页面刷新即丢 client 缓存（host 缓存仍在时重开对话框仍有内容）。

## 相关文件

- `plugins/auto-update/install.mjs` —— desktop-only 安装 wrapper，其他 profile 只 skip
- `plugins/auto-update/dsh-auto-update/README.md` —— 插件自身的用途、组成、构建与不做项
- `plugins/auto-update/dsh-auto-update/package.json`、`cordis.patch.yml` —— bundle 声明与 `id: auto-update` 插入行
- `plugins/auto-update/dsh-auto-update/src/index.ts` —— 路由注册、`mode=local|check|cached` 分派与两道门
- `plugins/auto-update/dsh-auto-update/src/paths.ts` —— 仓库根、`DSH_HOME`、git 行清单与 `plugins/` 过滤
- `plugins/auto-update/dsh-auto-update/src/plugin-specs.ts` —— 安装脚本扫描与 npm 插件行
- `plugins/auto-update/dsh-auto-update/src/version.ts` —— npm 行的版本比较
- `plugins/auto-update/dsh-auto-update/src/git.ts` —— git 调用、远端默认分支解析与错误摘要
- `plugins/auto-update/dsh-auto-update/src/check.ts` —— `mode=local|check` 检测、单飞、有界并行、递归 fetch 降级与模块级缓存
- `plugins/auto-update/dsh-auto-update/src/npm.ts` —— git 行 npm 发布状态、npm 行的 `<name>/latest` 探测、传输层熔断与 10s 阶段预算
- `plugins/auto-update/dsh-auto-update/src/update.ts` —— 就地更新（git 行与按脚本合并的 npm 行）与 NDJSON 流
- `plugins/auto-update/dsh-auto-update/src/changelog.ts` —— 提交列表、`count`/`diffstat`、git 行 Release 说明与 npm 行的 `buildNpmChangelog`（Release 列表与版本区间筛选）
- `plugins/auto-update/dsh-auto-update/src/client/**` —— 入口按钮、两类行的对话框、更新日志弹窗（git 行 AI 摘要与 npm 行 Release 渲染）、AI 更新派发
- `plugins/auto-update/dsh-auto-update/tests/**` —— 安装脚本扫描、版本比较、脚本改写、npm 提示词与 npm 行更新日志的单元测试
- `scripts/desktop.mjs` —— `runDesktop()` 注入 `DSH_GUI_ROOT`
- `docs/dsh-gui/desktop-app.md` —— desktop 构建与插件安装
- `docs/dsh-gui/nested-clone-layout.md` —— 仓库根与运行时根两个契约
