/**
 * dsh-desktop-tabs host half, remote-connection module.
 *
 * One tab carrying an `ssh` or `wsl` descriptor becomes a loadable URL by
 * starting a long-lived `dsh web` inside a `dsh-gui` tmux session on the remote
 * side, then either forwarding the remote loopback port through an SSH tunnel
 * (SSH) or using WSL2's localhost forwarding directly (WSL), and probing the
 * resulting URL before reporting `up`. The session/token files are shared with
 * `plugins/remote/dsh-remote`; `./session.ts` implements the lifecycle and
 * `./wsl.ts` the `wsl.exe` transport.
 *
 * A tab carrying a `remote` descriptor is served by `../remote-tab/` instead:
 * the caller passes that module's bridge as `options.remote`, its statuses are
 * merged into `GET /connections`, and `up`/`down`/`forget` are dispatched to it
 * so a saved remote connection is never mistaken for a configured SSH/WSL tab.
 *
 * `registerRemoteConnections` exposes the manager over these loopback-only routes:
 *
 * - `GET  /desktop-tabs/api/connections` — state and connection log of every remote tab
 * - `POST /desktop-tabs/api/connections/<id>/up` — connect, answer `{ url }`
 * - `POST /desktop-tabs/api/connections/<id>/down` — disconnect the local side only
 * - `POST /desktop-tabs/api/connections/<id>/restart` — stop the remote dsh and relaunch it
 * - `POST /desktop-tabs/api/connections/<id>/shutdown` — stop the remote dsh and its tmux session
 * - `POST /desktop-tabs/api/connections/<id>/forget` — stop the child, revoke it, remove its home
 * - `GET  /desktop-tabs/api/ssh-hosts` — importable `~/.ssh/config` destinations
 * - `GET  /desktop-tabs/api/wsl-hosts` — installed WSL distributions
 *
 * The route posture (loopback bind, same-origin fence, `no-store`, 405) mirrors
 * `../index.ts`: the connection responses carry a remote launch token, so they
 * are served only while the web server is bound to the loopback address. No
 * route reads credentials, and no ssh/wsl command carries a password or key
 * argument.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'

import type { RemoteTabBridge } from '../remote-tab/types.ts'
import { readConfiguredRemoteTabs } from './config.ts'
import { readSshHosts } from './ssh-config.ts'
import { RemoteConnectionManager } from './session.ts'
import { redactToken } from './text.ts'
import { readWslHosts, wslAvailable } from './wsl.ts'
import type {
  RemoteConnections,
  RemoteConnectionsOptions,
  RemoteLogger,
  RemoteTargetSource,
  RemoteWebServer,
} from './types.ts'

export type {
  RemoteConnectionStatus,
  RemoteConnections,
  RemoteConnectionsOptions,
  RemoteLogger,
  RemoteRoute,
  RemoteTab,
  RemoteTargetPair,
  RemoteTargetSource,
  RemoteWebServer,
} from './types.ts'
export type { ConfiguredRemoteTab, ConfiguredSshTab, SshSpec, WslSpec } from './config.ts'
export type { SshHostEntry } from './ssh-config.ts'
export type { RemoteChannel, RemoteLaunch, RemoteTarget, TmuxSessionState } from './commands.ts'
export type { WslAvailability, WslHostEntry, WslPortState, WslRun } from './wsl.ts'
export { readConfiguredRemoteTabs, readConfiguredSshTabs } from './config.ts'
export {
  CD_FAILED_MARKER,
  DEFAULT_WSL_PORT,
  PROBE_MARKER,
  REMOTE_LOG,
  REMOTE_TOKEN_FILE,
  SESSION_DEAD_MARKER,
  SESSION_GONE_MARKER,
  TMUX_SESSION,
  URL_TIMEOUT_MARKER,
  appendServeFlags,
  channelLabel,
  defaultStartCommand,
  describeLaunch,
  healthVerdict,
  isValidToken,
  killSessionScript,
  launchUrlFromLogScript,
  paneStartCommandScript,
  parseLaunchToken,
  parseLaunchUrl,
  parsePanePort,
  parsePinnedPort,
  parseSessionState,
  persistTokenScript,
  probeScript,
  resolveTarget,
  sessionStateScript,
  startCommandPinsPort,
  startSessionScript,
  storedTokenScript,
  waitForLaunchUrlScript,
} from './commands.ts'
export {
  WSL_PORT_BUSY,
  WSL_PORT_FREE,
  WSL_PORT_UNKNOWN,
  WslCommandError,
  classifyWslStartFailure,
  decodeWslOutput,
  parseWslDistroList,
  parseWslPortFree,
  readWslHosts,
  runWsl,
  wslAvailable,
  wslChannelDiagnosis,
  wslPortFreeScript,
} from './wsl.ts'
export { isLoopbackPortFree } from './ports.ts'
export {
  STABLE_PORT_ATTEMPTS,
  STABLE_PORT_MAX,
  STABLE_PORT_MIN,
  chooseLocalTunnelPort,
  fnv1a32,
  stablePortCandidates,
} from './port.ts'
export type { LocalPortChoice, LocalPortOptions } from './port.ts'
export { errorExcerpt, redactToken, stripAnsi } from './text.ts'
export { MAX_PORT_ATTEMPTS, MAX_PORT_SCAN } from './session.ts'

/** Route prefix owned by the connection routes. */
export const CONNECTIONS_ROUTE_PREFIX = '/desktop-tabs/api/connections'

/** Route serving the importable SSH destinations. */
export const SSH_HOSTS_PATH = '/desktop-tabs/api/ssh-hosts'

/** Route serving the installed WSL distributions. */
export const WSL_HOSTS_PATH = '/desktop-tabs/api/wsl-hosts'

/** `/<tabId>/<action>` below the connection prefix. */
const ACTION_PATTERN = /^\/([^/]+)\/(up|down|restart|shutdown|forget)$/

/**
 * Create the in-process connection manager.
 * @param options - harness home, tab source, and optional logger.
 * @returns the manager the host half drives.
 */
export function createRemoteConnections(options: RemoteConnectionsOptions): RemoteConnections {
  return new RemoteConnectionManager(options)
}

/**
 * Register the remote-connection routes on the host web server.
 *
 * Registration is refused off the loopback bind, exactly as `../index.ts` refuses
 * to publish tab URLs there: these responses carry remote launch tokens.
 * @param ctx - Cordis context; only its optional `logger` is read.
 * @param webServer - web server owning the routes.
 * @param options - harness home plus, optionally, the host half's own target rows
 * (a plain tab array or its `{ tabs, connections }` response); without it the rows
 * are read from `<dshHome>/gui/desktop-tabs.json`. `remote` is the remote-tab
 * bridge: its statuses are merged into the status route, and `up`/`down`/`forget`
 * for an id it owns never reach the SSH/WSL manager.
 * @returns a disposer removing the routes and stopping every connection.
 */
export function registerRemoteConnections(
  ctx: unknown,
  webServer: RemoteWebServer,
  options: { dshHome: string; tabs?: () => Promise<RemoteTargetSource>; remote?: RemoteTabBridge },
): () => void {
  const logger = loggerOf(ctx)
  if (webServer.host !== undefined && webServer.host !== '127.0.0.1') {
    logger?.error(`[dsh-desktop-tabs] refusing to register ${CONNECTIONS_ROUTE_PREFIX}: the connection routes carry remote launch tokens and must stay on the loopback bind (webServer.host is ${webServer.host})`)
    return () => {}
  }
  const connections = createRemoteConnections({
    dshHome: options.dshHome,
    tabs: options.tabs ?? (async () => readConfiguredRemoteTabs(options.dshHome)),
    ...(logger === undefined ? {} : { logger }),
  })
  const routes = [
    webServer.register({
      kind: 'exact',
      path: CONNECTIONS_ROUTE_PREFIX,
      handler: (req, res) => { respondStatus(req, res, connections, options.remote) },
    }),
    webServer.register({
      kind: 'prefix',
      path: CONNECTIONS_ROUTE_PREFIX,
      handler: async (req, res) => { await respondAction(req, res, connections, options.remote, logger) },
    }),
    webServer.register({
      kind: 'exact',
      path: SSH_HOSTS_PATH,
      handler: (req, res) => { respondSshHosts(req, res) },
    }),
    webServer.register({
      kind: 'exact',
      path: WSL_HOSTS_PATH,
      handler: async (req, res) => { await respondWslHosts(req, res, logger) },
    }),
  ]
  return () => {
    for (const dispose of routes.reverse()) dispose()
    connections.dispose()
    options.remote?.dispose()
  }
}

/** Answer `GET /desktop-tabs/api/connections`. */
function respondStatus(
  req: IncomingMessage,
  res: ServerResponse,
  connections: RemoteConnections,
  remote: RemoteTabBridge | undefined,
): void {
  const head = req.method === 'HEAD'
  if (req.method !== 'GET' && !head) {
    res.writeHead(405, { allow: 'GET, HEAD' })
    res.end()
    return
  }
  if (!sameOrigin(req)) {
    writeJson(res, 403, { error: 'untrusted origin' }, head)
    return
  }
  // One merged list: SSH/WSL rows first, then remote-tab rows (which include an
  // idle row for every configured remote connection).
  const rows = new Map(connections.status().map((row) => [row.id, row]))
  for (const row of remote?.status() ?? []) rows.set(row.id, row)
  writeJson(res, 200, { connections: [...rows.values()] }, head)
}

/** Answer `POST /desktop-tabs/api/connections/<id>/up|down|restart|shutdown|forget`. */
async function respondAction(
  req: IncomingMessage,
  res: ServerResponse,
  connections: RemoteConnections,
  remote: RemoteTabBridge | undefined,
  logger: RemoteLogger | undefined,
): Promise<void> {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' })
    res.end()
    return
  }
  if (!sameOrigin(req)) {
    writeJson(res, 403, { error: 'untrusted origin' }, false)
    return
  }
  const pathname = pathnameOf(req)
  const match = pathname === undefined ? null : ACTION_PATTERN.exec(pathname.slice(CONNECTIONS_ROUTE_PREFIX.length))
  if (match === null) {
    writeJson(res, 404, { error: 'not found' }, false)
    return
  }
  let id: string
  try {
    id = decodeURIComponent(match[1])
  } catch {
    writeJson(res, 400, { error: 'malformed tab id' }, false)
    return
  }
  // The action body carries nothing; the request is drained so the socket can close.
  req.resume()
  // A saved remote connection is dispatched to the remote-tab bridge; only the
  // remaining ids belong to the SSH/WSL manager.
  const remoteTab = remote?.connectionFor(id)
  const action = match[2]
  if (action === 'forget') {
    if (remote === undefined || remoteTab === undefined) {
      writeJson(res, 404, { error: `'${id}' is not a saved remote connection` }, false)
      return
    }
    try {
      await remote.forget(id)
      writeJson(res, 200, { id, ok: true }, false)
    } catch (error: unknown) {
      const reason = redactToken(message(error))
      logger?.warn(`[dsh-desktop-tabs] remote-tab '${id}' failed to forget: ${reason}`)
      writeJson(res, 502, { id, error: reason }, false)
    }
    return
  }
  if (action === 'up') {
    try {
      const { url } = remoteTab === undefined || remote === undefined
        ? await connections.up(id)
        : await remote.up(remoteTab)
      writeJson(res, 200, { id, url }, false)
    } catch (error) {
      const reason = redactToken(message(error))
      logger?.warn(`[dsh-desktop-tabs] remote '${id}' failed to connect: ${reason}`)
      writeJson(res, 502, { id, error: reason }, false)
    }
    return
  }
  if (action === 'restart') {
    try {
      const { url } = remoteTab === undefined || remote === undefined
        ? await connections.restart(id)
        : await remote.restart(id)
      writeJson(res, 200, { id, url }, false)
    } catch (error) {
      const reason = redactToken(message(error))
      logger?.warn(`[dsh-desktop-tabs] remote '${id}' failed to restart: ${reason}`)
      writeJson(res, 502, { id, error: reason }, false)
    }
    return
  }
  if (action === 'shutdown') {
    if (remoteTab !== undefined) {
      writeJson(res, 400, { id, error: `'${id}' is not an ssh or wsl connection` }, false)
      return
    }
    try {
      await connections.shutdown(id)
      writeJson(res, 200, { id, ok: true }, false)
    } catch (error: unknown) {
      const reason = redactToken(message(error))
      logger?.warn(`[dsh-desktop-tabs] remote '${id}' failed to shut down: ${reason}`)
      writeJson(res, 502, { id, error: reason }, false)
    }
    return
  }
  if (remoteTab !== undefined && remote !== undefined) await remote.down(id)
  else await connections.down(id)
  writeJson(res, 200, { id, ok: true }, false)
}

/** Answer `GET /desktop-tabs/api/ssh-hosts`. */
function respondSshHosts(req: IncomingMessage, res: ServerResponse): void {
  const head = req.method === 'HEAD'
  if (req.method !== 'GET' && !head) {
    res.writeHead(405, { allow: 'GET, HEAD' })
    res.end()
    return
  }
  if (!sameOrigin(req)) {
    writeJson(res, 403, { error: 'untrusted origin' }, head)
    return
  }
  writeJson(res, 200, { hosts: readSshHosts() }, head)
}

/**
 * Answer `GET /desktop-tabs/api/wsl-hosts`.
 *
 * An unavailable or failing WSL answers an empty list plus the reason rather
 * than an error status: the connection panel's third group simply has nothing to
 * offer, and a missing WSL install is not a failure of the tab list.
 */
async function respondWslHosts(req: IncomingMessage, res: ServerResponse, logger: RemoteLogger | undefined): Promise<void> {
  const head = req.method === 'HEAD'
  if (req.method !== 'GET' && !head) {
    res.writeHead(405, { allow: 'GET, HEAD' })
    res.end()
    return
  }
  if (!sameOrigin(req)) {
    writeJson(res, 403, { error: 'untrusted origin' }, head)
    return
  }
  const availability = wslAvailable()
  if (!availability.available) {
    logger?.warn(`[dsh-desktop-tabs] WSL 主机列表不可用：${availability.error ?? 'unknown reason'}`)
    writeJson(res, 200, { hosts: [], error: availability.error ?? 'WSL 不可用' }, head)
    return
  }
  try {
    writeJson(res, 200, { hosts: await readWslHosts() }, head)
  } catch (error) {
    const reason = message(error)
    logger?.warn(`[dsh-desktop-tabs] 读取 WSL 发行版列表失败：${reason}`)
    writeJson(res, 200, { hosts: [], error: reason }, head)
  }
}

/** Write one JSON response; `no-store` because the payload can carry a token. */
function writeJson(res: ServerResponse, status: number, payload: unknown, head: boolean): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  if (head) res.end()
  else res.end(body)
}

/**
 * Minimal same-origin fence, mirroring `../index.ts`: a cross-site marker is
 * refused, an absent `origin` (a same-origin request, including the desktop
 * shell's forwarded one, which drops both markers) is allowed, and a present one
 * must match `host`.
 */
function sameOrigin(req: IncomingMessage): boolean {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers['origin']
  if (origin === undefined) return true
  const host = req.headers['host']
  if (host === undefined) return false
  try {
    return new URL(origin).host === new URL(`http://${host}`).host
  } catch {
    return false
  }
}

/** @returns the request pathname, or undefined for an unparsable URL. */
function pathnameOf(req: IncomingMessage): string | undefined {
  try {
    return new URL(req.url ?? '/', 'http://x').pathname
  } catch {
    return undefined
  }
}

/** Read the Cordis logger off a loosely typed context, if it carries a full one. */
function loggerOf(ctx: unknown): RemoteLogger | undefined {
  if (typeof ctx !== 'object' || ctx === null) return undefined
  const candidate = (ctx as { logger?: Partial<RemoteLogger> }).logger
  if (typeof candidate !== 'object' || candidate === null) return undefined
  const { info, warn, error } = candidate
  if (typeof info !== 'function' || typeof warn !== 'function' || typeof error !== 'function') return undefined
  return candidate as RemoteLogger
}

/** @returns an error's message, or its string form. */
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
