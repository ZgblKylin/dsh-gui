/**
 * Pure-logic tests of the remote-connection module, run against the built
 * package (`../lib/index.js`). They cover the tmux session-ensure scripts (the
 * MISSING/ALIVE states and the restart command), the launch-token file helpers,
 * remote port discovery (the pane command and the launch log), the liveness
 * verdict, the stable local tunnel-port derivation (candidates, an occupied
 * candidate moving forward, the OS fallback), and — at the script level — that
 * `down` no longer carries any remote stop/kill machinery. The tail of the file
 * covers the WSL host route's registration and posture, using a fake web server
 * so no `wsl.exe` is started.
 *
 * Usage (from the package directory): node tests/remote.test.mjs
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const here = dirname(fileURLToPath(import.meta.url))
const entryPath = join(here, '..', 'lib', 'index.js')
const built = readFileSync(entryPath, 'utf8')
const mod = await import(pathToFileURL(entryPath))

/** One resolved remote target, matching {@link RemoteLaunch} construction. */
const target = {
  id: 'peer',
  host: 'peer',
  dshHome: '~/dsh-gui-home/.dsh',
  dshBin: '~/dsh-gui-home/.harness/node_modules/@deepseek-ai/dsh/lib/bin.js',
  node: 'node',
  port: 0,
  workdir: '',
  startCommand: '',
}

// ---------------------------------------------------------------- session ensure
assert.ok(mod.sessionStateScript().includes('tmux has-session -t dsh-gui'), 'state script reads the shared session')
assert.ok(mod.sessionStateScript().includes('#{pane_dead}'), 'state script reads pane liveness')
assert.equal(mod.parseSessionState('output with ALIVE'), 'ALIVE')
assert.equal(mod.parseSessionState('output with STALE'), 'STALE')
assert.equal(mod.parseSessionState('no session here'), 'MISSING')
assert.equal(mod.parseSessionState(''), 'MISSING')

// MISSING 分支不 kill（并发首连互不杀会话），重启/STALE 分支才先 kill。
const startMissing = mod.startSessionScript(target, false)
assert.ok(!startMissing.includes('kill-session'), 'a MISSING-branch start must not kill an existing session')
assert.ok(startMissing.includes(`if tmux has-session -t ${mod.TMUX_SESSION}`), 'a MISSING-branch start refuses once a concurrent attempt created the session')
assert.ok(startMissing.includes('tmux new-session -d -s dsh-gui'), 'a MISSING-branch start still creates the session')

const start = mod.startSessionScript(target, true)
assert.ok(start.includes(`tmux kill-session -t ${mod.TMUX_SESSION}`), 'restart path kills an existing session')
assert.ok(start.includes('rm -f') && start.includes('$HOME'), 'restart path clears the stale token')
assert.ok(start.includes('tmux new-session -d -s dsh-gui'), 'restart path creates the shared session')
assert.ok(start.includes('bash -l -i -c'), 'the pane runs as an interactive login bash')
assert.ok(start.includes('--host 127.0.0.1') && start.includes('--port 0'), 'the launch carries the loopback bind and the configured port')
assert.ok(!start.includes('nohup'), 'tmux detaches the pane, no nohup is needed')

// 旧日志里的 `dsh web:` 行必须在新会话建立前消失：pane 是交互式登录 shell，rc 初始化期间
// `> $log` 尚未执行，采集端口会读到上一轮的端口并给死端口开隧道（旧后端已 kill 时必现）。
for (const [label, script] of [['MISSING', startMissing], ['restart', start]]) {
  const rm = script.indexOf('rm -f')
  const create = script.indexOf('tmux new-session')
  assert.ok(rm !== -1 && rm < create, `${label} start clears the shared log/token before creating the session`)
}
const kill = mod.killSessionScript()
assert.ok(kill.includes(`tmux kill-session -t ${mod.TMUX_SESSION}`), 'kill stops the shared session')
assert.ok(!kill.includes('rm -f'), 'kill leaves the shared files to the next start, so a failed launch keeps its log')
assert.ok(start.includes('rm -f') && start.includes('{ node -v'), 'the pane clears the log itself before the redirected launch block')

const configured = { ...target, workdir: '/src/myapp', startCommand: 'npm run harness' }
const startConfigured = mod.startSessionScript(configured, true)
// 工作目录与命令在 pane 脚本里还会被嵌套引号包裹，路径文本本身保持原样。
assert.ok(startConfigured.includes('/src/myapp'), 'a configured workdir is entered')
assert.ok(startConfigured.includes('npm run harness -- --host 127.0.0.1 --port 0'), 'a configured command gets the serve flags')

const describe = mod.describeLaunch(configured)
assert.ok(describe.includes('/src/myapp') && describe.includes('npm run harness'), 'describeLaunch names the workdir and command')

// 共享日志与 token 文件必须指向真实的 `$HOME/...` 路径：`homePathWord` 用双引号整体
// 包裹（`$HOME` 展开、后缀字面、防空格 home 分词）。坏形态 `"$HOME'..."` 会把撇号当
// 字面量，生成带撇号的垃圾文件，并破坏与 dsh-remote 的共享后端契约。
// （`$HOME'...'` 不出现在双引号内时为合法 POSIX，用于 dshHome/dshBin 等 remotePath；
// 断言只针对共享日志/token 文件的 `homePathWord` 形态。）
const GOOD_LOG = '"$HOME/.dsh-gui-remote.log"'
const GOOD_TOKEN = '"$HOME/.dsh-gui-remote.token"'
const BAD_LOG = "\"$HOME'/.dsh-gui-remote.log'\""
const BAD_TOKEN = "\"$HOME'/.dsh-gui-remote.token'\""

assert.ok(mod.storedTokenScript().includes(GOOD_TOKEN) && !mod.storedTokenScript().includes(BAD_TOKEN), 'stored-token read uses the real shared token path')
assert.ok(mod.waitForLaunchUrlScript().includes(GOOD_LOG) && !mod.waitForLaunchUrlScript().includes(BAD_LOG), 'the wait reads the real shared log path')
assert.ok(mod.launchUrlFromLogScript().includes(GOOD_LOG) && !mod.launchUrlFromLogScript().includes(BAD_LOG), 'the log tail uses the real shared log path')
assert.ok(mod.persistTokenScript('AbCdEf_gH-123456').includes(GOOD_TOKEN) && !mod.persistTokenScript('AbCdEf_gH-123456').includes(BAD_TOKEN), 'the token write uses the real shared token path')
for (const scriptText of [start, startMissing, startConfigured]) {
  assert.ok(scriptText.includes(GOOD_LOG) && scriptText.includes(GOOD_TOKEN), 'the start scripts redirect to and clear the real shared log/token paths')
  assert.ok(!scriptText.includes(BAD_LOG) && !scriptText.includes(BAD_TOKEN), 'the start scripts carry no apostrophe-glued shared paths')
}

// ---------------------------------------------------------------- token helpers
assert.equal(mod.isValidToken('AbCdEf_gH-123456'), true)
assert.equal(mod.isValidToken('short'), false)
assert.equal(mod.isValidToken('has space value'), false)
assert.equal(mod.isValidToken('has.dot'), false)
assert.ok(mod.storedTokenScript().includes('.dsh-gui-remote.token'), 'stored-token read names the shared file')
const persist = mod.persistTokenScript('AbCdEf_gH-123456')
assert.ok(persist.includes('umask 077'), 'token write uses an owner-only file mode')
assert.ok(persist.includes('AbCdEf_gH-123456'), 'token write carries the value')

// ---------------------------------------------------------------- port discovery
const paneScript = mod.paneStartCommandScript()
assert.ok(paneScript.includes('tmux list-panes -t dsh-gui'), 'pane read targets the shared session')
assert.equal(mod.parsePanePort('bash -l -i -c \'... --port 0 ...\''), 0, '--port 0 must fall back to the log')
assert.equal(mod.parsePanePort('bash -l -i -c \'... --port 3080 ...\''), 3080)
assert.equal(mod.parsePanePort('... --port=2412 ...'), 2412)
assert.equal(mod.parsePanePort(''), 0)
assert.equal(mod.parsePanePort('no port here'), 0)

const launchLine = 'dsh web: http://127.0.0.1:33111/?token=aBcDeFgHiJkLmNpQ'
const parsed = mod.parseLaunchUrl('peer', launchLine)
assert.equal(parsed.remotePort, 33111, 'the launch URL names the real port (--port 0 case)')
assert.equal(parsed.token, 'aBcDeFgHiJkLmNpQ')
const legacy = mod.parseLaunchUrl('peer', 'dsh web: http://127.0.0.1:33111/')
assert.equal(legacy.remotePort, 33111)
assert.equal(legacy.token, null, 'a legacy dsh has no token')
assert.throws(() => mod.parseLaunchUrl('peer', 'nothing to parse'), /no launch URL/)

const waitScript = mod.waitForLaunchUrlScript()
assert.ok(waitScript.includes('dsh web:.*https?://'), 'the wait polls the shared log for the launch URL')
assert.ok(waitScript.includes('#{pane_dead}'), 'the wait detects a pane that died during boot')
assert.ok(waitScript.includes('TABS_SESSION_DEAD'), 'the wait reports a dead pane')
assert.ok(waitScript.includes('.dsh-gui-remote.log'), 'the wait reads the shared log')

assert.equal(mod.parseLaunchToken(launchLine), 'aBcDeFgHiJkLmNpQ')
assert.equal(mod.parseLaunchToken('dsh web: http://127.0.0.1:33111/'), null)
assert.equal(mod.parseLaunchToken('nothing'), null)

// ---------------------------------------------------------------- liveness verdict
assert.equal(mod.healthVerdict(200, undefined), true, 'legacy bare 2xx is alive')
assert.equal(mod.healthVerdict(204, undefined), true)
assert.equal(mod.healthVerdict(401, 303), true, 'token 303 is alive')
assert.equal(mod.healthVerdict(401, 200), true, 'token 2xx is alive')
assert.equal(mod.healthVerdict(401, undefined), false, 'token-gated backend pending without a token')
assert.equal(mod.healthVerdict(401, 302), false, 'a bare redirect is not an alive token answer')
assert.equal(mod.healthVerdict(401, 404), false)
assert.equal(mod.healthVerdict(undefined, 303), false, 'nothing answering is not alive')
assert.equal(mod.healthVerdict(403, undefined), false)

// ---------------------------------------------------------------- down teardown
// `down`/`dispose` tear the local tunnel only; the module must no longer export
// or define any remote stop/kill/reap machinery. Script-level assertions against
// both the export surface and the built artifact.
for (const symbol of [
  'startScript', 'stopScript', 'waitScript', 'parseLaunch',
  'spawnSshDetached', 'reapStaleRemoteProcesses',
  'rememberRemoteProcess', 'forgetRemoteProcess', 'remoteSurvived',
]) {
  assert.equal(symbol in mod, false, `${symbol} must no longer be exported`)
}
assert.ok(!built.includes('stopScript('), 'no remote stop command in the built bundle')
assert.ok(!built.includes('spawnSshDetached'), 'no detached-remote cleanup in the built bundle')
assert.ok(!built.includes('TABS_PID'), 'no pid-marker launch output in the built bundle')
assert.ok(!built.includes('TABS_PGID'), 'no pgid-marker launch output in the built bundle')
assert.ok(!built.includes('TABS_REMOTE_STILL_ALIVE'), 'no survival-marker cleanup in the built bundle')
assert.ok(!built.includes('desktop-tabs-remote.json'), 'no orphan-process record file in the built bundle')

// ---------------------------------------------------------------- WSL route
// A fake RemoteWebServer records what registration installs. The handlers are
// invoked directly for the two posture checks that answer before any WSL call,
// so the suite never starts `wsl.exe`.
const registered = []
const webServer = {
  host: '127.0.0.1',
  register(route) {
    registered.push(route)
    return () => {
      const at = registered.indexOf(route)
      if (at !== -1) registered.splice(at, 1)
    }
  },
}
const routeHome = mkdtempSync(join(tmpdir(), 'dsh-desktop-tabs-routes-'))
const disposeRoutes = mod.registerRemoteConnections({}, webServer, { dshHome: routeHome })
assert.ok(registered.some(route => route.path === mod.WSL_HOSTS_PATH), 'the WSL host list route is registered')
assert.ok(registered.some(route => route.path === mod.SSH_HOSTS_PATH), 'the SSH host list route is still registered')
assert.ok(registered.some(route => route.path === mod.CONNECTIONS_ROUTE_PREFIX && route.kind === 'exact'), 'the status route is registered')
assert.ok(registered.some(route => route.path === mod.CONNECTIONS_ROUTE_PREFIX && route.kind === 'prefix'), 'the action route is registered')
assert.equal(mod.WSL_HOSTS_PATH, '/desktop-tabs/api/wsl-hosts', 'the WSL host route path is the documented one')

/** A minimal ServerResponse double for the posture checks. */
function fakeResponse() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers) { this.status = status; this.headers = headers ?? {} },
    end(body) { if (body !== undefined) this.body = body },
  }
}
const wslRoute = registered.find(route => route.path === mod.WSL_HOSTS_PATH)
const wrongMethod = fakeResponse()
await wslRoute.handler({ method: 'POST', url: mod.WSL_HOSTS_PATH, headers: {} }, wrongMethod)
assert.equal(wrongMethod.status, 405, 'POST /wsl-hosts answers 405')
assert.equal(wrongMethod.headers.allow, 'GET, HEAD', 'the WSL host route advertises GET/HEAD')
const crossSite = fakeResponse()
await wslRoute.handler({ method: 'GET', url: mod.WSL_HOSTS_PATH, headers: { 'sec-fetch-site': 'cross-site' } }, crossSite)
assert.equal(crossSite.status, 403, 'cross-site /wsl-hosts answers 403')

disposeRoutes()
assert.equal(registered.length, 0, 'the disposer removes every route')
rmSync(routeHome, { recursive: true, force: true })

// ---------------------------------------------------------------- restart
// `restart` is the one action allowed to send a remote stop command: it tears
// the local side down, kills the shared tmux session, and only then runs the
// normal `up` flow. The order is asserted through the manager's own methods so
// the test never spawns ssh/wsl; the remote-tab bridge dispatch is asserted
// through the action route with a fake bridge.
{
  const restartHome = mkdtempSync(join(tmpdir(), 'dsh-desktop-tabs-restart-'))
  const calls = []
  const manager = mod.createRemoteConnections({ dshHome: restartHome, tabs: async () => [] })
  manager.targetFor = async (id) => ({ id, channel: { kind: 'ssh', host: 'peer' } })
  manager.teardownLocal = (id) => { calls.push(['down', id]) }
  manager.runTracked = async (id, channel, command) => {
    calls.push(['kill', id, command])
    return ''
  }
  manager.establish = async (id) => {
    calls.push(['up', id])
    return { url: 'http://127.0.0.1:45678/?token=RestartedToken' }
  }
  const restarted = await manager.restart('peer')
  assert.deepEqual(calls.map((entry) => entry[0]), ['down', 'kill', 'up'], 'restart tears down locally, kills the remote session, then reconnects')
  assert.equal(calls[1][1], 'peer', 'the kill targets the advertised tab')
  assert.ok(calls[1][2].includes(`tmux kill-session -t ${mod.TMUX_SESSION}`), 'restart kills the shared tmux session')
  assert.equal(restarted.url, 'http://127.0.0.1:45678/?token=RestartedToken', 'restart answers the fresh URL')
  manager.dispose()

  // Route dispatch: a saved remote-tab id goes through the bridge's restart,
  // an unknown id stays with the SSH/WSL manager and fails without spawning.
  const restartWebServer = {
    host: '127.0.0.1',
    routes: [],
    register(route) {
      this.routes.push(route)
      return () => {
        const at = this.routes.indexOf(route)
        if (at !== -1) this.routes.splice(at, 1)
      }
    },
  }
  const remoteCalls = []
  const fakeRemote = {
    status: () => [],
    connectionFor: (id) => (id === 'remote-1'
      ? { id, title: '远程', remote: { targetDeviceId: 'device-1', workspacePath: '/w' } }
      : undefined),
    up: async () => { throw new Error('up must not be used by the restart test') },
    down: async (id) => { remoteCalls.push(['down', id]) },
    restart: async (id) => {
      remoteCalls.push(['restart', id])
      return { url: 'http://127.0.0.1:45679/?token=ChildToken' }
    },
    forget: async () => {},
    dispose: () => {},
  }
  const disposeRestartRoutes = mod.registerRemoteConnections({}, restartWebServer, {
    dshHome: restartHome,
    tabs: async () => [],
    remote: fakeRemote,
  })
  const actionRoute = restartWebServer.routes.find((route) => route.path === mod.CONNECTIONS_ROUTE_PREFIX && route.kind === 'prefix')

  const restartResponse = fakeResponse()
  await actionRoute.handler({
    method: 'POST',
    url: `${mod.CONNECTIONS_ROUTE_PREFIX}/remote-1/restart`,
    headers: { host: '127.0.0.1:1' },
    resume() {},
  }, restartResponse)
  assert.equal(restartResponse.status, 200, 'POST /restart is routed')
  assert.deepEqual(JSON.parse(restartResponse.body), { id: 'remote-1', url: 'http://127.0.0.1:45679/?token=ChildToken' }, 'restart answers the fresh URL')
  assert.deepEqual(remoteCalls, [['restart', 'remote-1']], 'a remote-tab id dispatches to the bridge restart')

  const unknownResponse = fakeResponse()
  await actionRoute.handler({
    method: 'POST',
    url: `${mod.CONNECTIONS_ROUTE_PREFIX}/not-remote/restart`,
    headers: { host: '127.0.0.1:1' },
    resume() {},
  }, unknownResponse)
  assert.equal(unknownResponse.status, 502, 'an unknown id is refused instead of spawning a connection')
  assert.match(JSON.parse(unknownResponse.body).error, /not a configured remote target/u)
  assert.deepEqual(remoteCalls, [['restart', 'remote-1']], 'the fake bridge is left alone for an unknown id')

  disposeRestartRoutes()
  rmSync(restartHome, { recursive: true, force: true })
}

// ---------------------------------------------------------------- shutdown
// `shutdown` is the other action allowed to send a remote stop command: it
// tears the local side down and kills the shared tmux session without starting
// a fresh backend.
{
  const shutdownHome = mkdtempSync(join(tmpdir(), 'dsh-desktop-tabs-shutdown-'))
  const calls = []
  const manager = mod.createRemoteConnections({ dshHome: shutdownHome, tabs: async () => [] })
  manager.targetFor = async (id) => ({ id, channel: { kind: 'ssh', host: 'peer' } })
  manager.teardownLocal = (id) => { calls.push(['down', id]) }
  manager.runTracked = async (id, channel, command) => {
    calls.push(['kill', id, command])
    return ''
  }
  manager.establish = async (id) => {
    calls.push(['up', id])
    return { url: 'http://127.0.0.1:45678/?token=ShutdownToken' }
  }
  await manager.shutdown('peer')
  assert.deepEqual(calls.map((entry) => entry[0]), ['down', 'kill'], 'shutdown tears down locally then kills the remote session without reconnecting')
  assert.equal(calls[1][1], 'peer', 'the shutdown kill targets the advertised tab')
  assert.ok(calls[1][2].includes(`tmux kill-session -t ${mod.TMUX_SESSION}`), 'shutdown kills the shared tmux session')
  assert.equal(manager.status().length, 0, 'a completed shutdown leaves no live connection record')
  const revived = await manager.up('peer')
  assert.equal(revived.url, 'http://127.0.0.1:45678/?token=ShutdownToken', 'a later up starts the backend again')
  assert.deepEqual(calls.map((entry) => entry[0]), ['down', 'kill', 'up'], 'up after shutdown establishes a fresh connection')
  manager.dispose()

  // Route dispatch: shutdown is for ssh/wsl connections only; a saved
  // remote-tab id is refused and an unknown id fails without spawning.
  const shutdownWebServer = {
    host: '127.0.0.1',
    routes: [],
    register(route) {
      this.routes.push(route)
      return () => {
        const at = this.routes.indexOf(route)
        if (at !== -1) this.routes.splice(at, 1)
      }
    },
  }
  const fakeRemote = {
    status: () => [],
    connectionFor: (id) => (id === 'remote-1'
      ? { id, title: '远程', remote: { targetDeviceId: 'device-1', workspacePath: '/w' } }
      : undefined),
    up: async () => { throw new Error('up must not be used by the shutdown test') },
    down: async () => { throw new Error('down must not be used by the shutdown test') },
    restart: async () => { throw new Error('restart must not be used by the shutdown test') },
    forget: async () => {},
    dispose: () => {},
  }
  const disposeShutdownRoutes = mod.registerRemoteConnections({}, shutdownWebServer, {
    dshHome: shutdownHome,
    tabs: async () => [],
    remote: fakeRemote,
  })
  const actionRoute = shutdownWebServer.routes.find((route) => route.path === mod.CONNECTIONS_ROUTE_PREFIX && route.kind === 'prefix')

  const remoteShutdown = fakeResponse()
  await actionRoute.handler({
    method: 'POST',
    url: `${mod.CONNECTIONS_ROUTE_PREFIX}/remote-1/shutdown`,
    headers: { host: '127.0.0.1:1' },
    resume() {},
  }, remoteShutdown)
  assert.equal(remoteShutdown.status, 400, 'shutdown on a remote-tab connection is refused')
  assert.match(JSON.parse(remoteShutdown.body).error, /ssh or wsl/u, 'the refusal names the supported connection kinds')

  const unknownShutdown = fakeResponse()
  await actionRoute.handler({
    method: 'POST',
    url: `${mod.CONNECTIONS_ROUTE_PREFIX}/not-remote/shutdown`,
    headers: { host: '127.0.0.1:1' },
    resume() {},
  }, unknownShutdown)
  assert.equal(unknownShutdown.status, 502, 'shutdown on an unknown id is refused')
  assert.match(JSON.parse(unknownShutdown.body).error, /not a configured remote target/u)

  disposeShutdownRoutes()
  rmSync(shutdownHome, { recursive: true, force: true })
}

// ---------------------------------------------------------------- local-only teardown
// `down`/`dispose` must stay local-only: disconnecting a tab with no established
// connection completes without running any remote/WSL command. The manager has
// no transport injection, so a stray command would spawn a real ssh/wsl client
// and fail or hang here; the WSL-internal termination flags would likewise show
// up in the built artifact.
const localOnly = mod.createRemoteConnections({ dshHome: routeHome, tabs: async () => [] })
await localOnly.down('wsl-unknown')
localOnly.dispose()
localOnly.dispose()
assert.ok(
  !/["']--terminate["']/u.test(built) && !/["']--shutdown["']/u.test(built),
  'no WSL-internal termination flag is ever passed to wsl.exe',
)

// ---------------------------------------------------------------- stable tunnel ports
// Chromium 按 origin 隔离 localStorage，SSH 标签的 origin 由本地隧道端口决定。端口必须
// 是连接 id 的纯函数，且被占用时只顺延候选；这里用假 probe/fallback 覆盖三条路径，
// 不占用真实端口。
const candidates = mod.stablePortCandidates('ssh-WSL')
assert.equal(candidates.length, mod.STABLE_PORT_ATTEMPTS, 'one candidate per attempt')
assert.equal(candidates[0], 46284, 'the first candidate is the FNV-1a derived port for ssh-WSL')
assert.deepEqual(candidates.slice(1, 3), [46285, 46286], 'an occupied candidate walks to the next port')
for (const port of candidates) {
  assert.ok(port >= mod.STABLE_PORT_MIN && port <= mod.STABLE_PORT_MAX, 'every candidate stays inside the stable range')
}
assert.deepEqual(mod.stablePortCandidates('ssh-WSL'), candidates, 'derivation is a pure function of the id')
assert.notEqual(mod.stablePortCandidates('ssh-peer')[0], candidates[0], 'different tabs start at different ports')
assert.equal(mod.fnv1a32('ssh-WSL'), 3522556278, 'FNV-1a is pinned to the 32-bit reference value')
assert.deepEqual(mod.stablePortCandidates('ssh-WSL', 0), [], 'zero attempts yields no candidate')
const rangeSize = mod.STABLE_PORT_MAX - mod.STABLE_PORT_MIN + 1
const wrapped = mod.stablePortCandidates('ssh-WSL', rangeSize)
assert.equal(new Set(wrapped).size, rangeSize, 'the candidate walk covers the whole range once')
assert.ok(wrapped.includes(mod.STABLE_PORT_MIN) && wrapped.includes(mod.STABLE_PORT_MAX), 'the candidate walk wraps at both ends')

const probed = []
const nextFree = await mod.chooseLocalTunnelPort('ssh-WSL', {
  probe: async (port) => {
    probed.push(port)
    return port !== candidates[0]
  },
  fallback: async () => {
    throw new Error('the fallback must not run while a candidate is free')
  },
})
assert.deepEqual(probed, candidates.slice(0, 2), 'a taken candidate advances exactly one step')
assert.deepEqual(nextFree, { port: candidates[1], stable: true }, 'the next free candidate is used')

const exhausted = []
let fallbackCalls = 0
const fallback = await mod.chooseLocalTunnelPort('ssh-WSL', {
  probe: async (port) => {
    exhausted.push(port)
    return false
  },
  fallback: async () => {
    fallbackCalls += 1
    return 51234
  },
})
assert.deepEqual(exhausted, candidates, 'every candidate is probed once before giving up')
assert.deepEqual(fallback, { port: 51234, stable: false }, 'an exhausted candidate set falls back to the OS port')
assert.equal(fallbackCalls, 1, 'the fallback source is asked exactly once')

console.log(`remote tests passed (${built.length} built bytes)`)
