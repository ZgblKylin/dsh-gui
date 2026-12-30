/**
 * dsh-ai-update browser half — the AI update bridge for the dsh-gui desktop
 * shell.
 *
 * The shell's update dialog posts "dsh-gui:ai-update" messages into the
 * embedded page (a synthetic window message dispatched at document top level,
 * where window.parent === window). This plugin does NOT create a session by
 * itself; it selects the 「智能体模式」(Agent Mode) preset (`ptc`) for the
 * session it lands on and prefills the prompt. Since `dsh-v0.4.1-alpha.1` the
 * harness no longer ships a built-in Creator preset, and `ptc` is the default
 * Agent Mode composition. It:
 *
 *  1. validates the request (type + version + requestId + prompt),
 *  2. selects the dsh-gui project directory — the standard workspace pick:
 *     uiWorkspace.connectWorkspace reuses the workspace's existing blank
 *     session (a fresh one is only minted when the workspace has none, exactly
 *     like clicking the workspace on the home screen) and opens it via
 *     uiWorkspace.openSession,
 *  3. auto-selects the 「智能体模式」(ptc) preset for that blank session via
 *     ctx.remote.agentPresets.select — the same selection the hero chip and
 *     the preset picker make, so the AI-update work runs under the Agent Mode
 *     composition (runtime inspection, plugin experiments, plugin manager
 *     tools) instead of the deployment default; a refusal fails the request
 *     rather than silently running under another preset,
 *  4. prefills the composer draft with the prompt,
 *  5. replies to window.parent with "dsh-gui:ai-update-result" so the shell
 *     can toast success/failure.
 *
 * Everything goes through public client services (sessions, workspaces,
 * uiWorkspace, conversation input resolver, and the remote agentPresets
 * namespace); no dsh-gui module is imported.
 */

const REQUEST_TYPE = 'dsh-gui:ai-update'
const RESULT_TYPE = 'dsh-gui:ai-update-result'
const PROTOCOL_VERSION = 1

/**
 * The 「智能体模式」(Agent Mode) preset id: the harness's shipped `ptc`
 * preset (default Agent Mode composition), whose plugins include
 * `tool-cordis`, `tool-registry-ptc` and `tool-plugin-manager` — the
 * composition an AI-update run of the dsh-gui repo (and its plugins /
 * harness submodule) is built for. The former built-in Creator preset
 * (`cordis`) was removed upstream since `dsh-v0.4.1-alpha.1`.
 */
const AI_UPDATE_PRESET_ID = 'ptc'

/** Wire shape the shell sends. */
interface AiUpdateRequest {
  type: 'dsh-gui:ai-update'
  version: number
  requestId: string
  prompt: string
}

/** Wire shape answered to window.parent. */
interface AiUpdateResult {
  type: 'dsh-gui:ai-update-result'
  version: number
  requestId: string
  ok: boolean
  error?: string
}

/** The session-controller client face; only the borrowed one-step scope is used. */
interface SessionsLike {
  scope(id: string): unknown | undefined
}

interface WorkspaceViewLike {
  workspaceId: string
  sessionIds: string[]
  path?: string
}

interface WorkspacesLike {
  list: {
    getSnapshot(): { items: WorkspaceViewLike[] }
  }
}

/** Workspace navigation service (owns the standard new-session workspace pick). */
interface UiWorkspaceLike {
  connectWorkspace(workspaceId: string): Promise<string>
  openSession(sessionId: string): void
}

/** Public per-session input face (the draft write the shell wants). */
interface SessionInputLike {
  setDraft(text: string): void
}

interface ConversationLike {
  input: {
    for(actx: unknown): SessionInputLike
  }
}

/** One selection RPC's flat result, as the Remote gateway answers it. */
interface RemoteSelectResultLike {
  ok: boolean
  value?: string
  error?: {
    message?: string
    details?: { reason?: unknown }
  }
}

/** The typed client Remote gateway — the `agentPresets` namespace only. */
interface RemoteLike {
  agentPresets: {
    select(sessionId: string, agentPreset: string): Promise<RemoteSelectResultLike>
  }
}

/** Structural client context — services resolved via ctx.get / ctx.remote. */
interface ClientCtxLike {
  get(name: 'conversation'): ConversationLike
  get(name: 'sessions'): SessionsLike
  get(name: 'workspaces'): WorkspacesLike
  get(name: 'uiWorkspace'): UiWorkspaceLike
  get(name: string): unknown
  remote: RemoteLike
  effect(cb: () => () => void): void
}

/** Required services (cordis fiber inject). `remote` / `remote:agentPresets`
 *  make `ctx.remote.agentPresets` available (each namespace is its own cordis
 *  service); the AI-update preset auto-selection relies on it. */
export const inject = ['sessions', 'workspaces', 'conversation', 'uiWorkspace', 'remote', 'remote:agentPresets']

/** Stable cordis plugin name. */
export const name = 'dsh-ai-update'

/** Validate an unknown message payload as an AI-update request. */
function isRequest(value: unknown): value is AiUpdateRequest {
  if (value === null || typeof value !== 'object') return false
  const data = value as Record<string, unknown>
  return data.type === REQUEST_TYPE
    && data.version === PROTOCOL_VERSION
    && typeof data.requestId === 'string'
    && typeof data.prompt === 'string' && data.prompt.trim() !== ''
}

/** Human-readable error text. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Reply to the embedding shell with the outcome. */
function reply(requestId: string, outcome: { ok: boolean; error?: string }): void {
  const message: AiUpdateResult = { type: RESULT_TYPE, version: PROTOCOL_VERSION, requestId, ...outcome }
  try {
    window.parent.postMessage(message, '*')
  } catch {
    // Parent gone (tab closed) — nothing left to inform.
  }
}

/** Wait briefly for the workspace list (it may still be loading on boot). */
async function ensureWorkspacesReady(workspaces: WorkspacesLike): Promise<void> {
  const deadline = Date.now() + 8000
  for (;;) {
    const snapshot = workspaces.list.getSnapshot()
    if (snapshot.items.length > 0) return
    if (Date.now() >= deadline) throw new Error('工作区列表尚未就绪，请稍后重试')
    await new Promise(resolve => setTimeout(resolve, 150))
  }
}

/** Basename of a workspace path (both separators; trailing ones ignored). */
function basenameOf(path: string): string {
  const trimmed = path.replace(/[\/]+$/, '')
  const index = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'))
  return index < 0 ? trimmed : trimmed.slice(index + 1)
}

/**
 * Pick the workspace to select on the home screen. The dsh-gui repository
 * workspace wins when registered (the update prompts use its relative paths),
 * then the first workspace. The current open session's workspace is not
 * exposed through public client services, so it cannot be preferred here.
 */
function resolveTargetWorkspace(workspaces: WorkspacesLike): string | undefined {
  const ws = workspaces.list.getSnapshot()
  const repo = ws.items.find(item => item.path !== undefined && basenameOf(item.path).toLowerCase() === 'dsh-gui')
  if (repo !== undefined) return repo.workspaceId
  return ws.items[0]?.workspaceId
}

/**
 * Run one request end to end.
 * @param request - validated shell request.
 */
async function run(ctx: ClientCtxLike, request: AiUpdateRequest): Promise<void> {
  const sessions = ctx.get('sessions')
  const workspaces = ctx.get('workspaces')
  const uiWorkspace = ctx.get('uiWorkspace')
  const conversation = ctx.get('conversation')

  await ensureWorkspacesReady(workspaces)
  const targetWorkspaceId = resolveTargetWorkspace(workspaces)
  if (targetWorkspaceId === undefined) {
    throw new Error('没有可用的工作区（请先在 dsh web 中注册 dsh-gui 项目目录）')
  }

  // The standard workspace pick: connectWorkspace reuses the workspace's
  // existing blank session (creates one only when the workspace has none —
  // the same as clicking the workspace on the home screen), then openSession
  // retains it (source 'mainView') so its Agent scope becomes addressable.
  const sessionId = await uiWorkspace.connectWorkspace(targetWorkspaceId)
  uiWorkspace.openSession(sessionId)

  // Auto-select the 「智能体模式」(ptc) preset for the blank session — the
  // same `agentPresets.select` the hero chip's pick makes. connectWorkspace
  // always lands on a blank
  // session, so the swap is legal; the AI-update work (dsh-gui repo hygiene,
  // plugin experiments, harness-submodule pinning) is exactly what that
  // composition is for. Selection is load-bearing: a refusal fails the
  // request instead of silently running the update under the deployment
  // default preset.
  const selected = await ctx.remote.agentPresets.select(sessionId, AI_UPDATE_PRESET_ID)
  if (!selected.ok) {
    const reason = selected.error?.details?.reason
    throw new Error(
      '无法自动选择「智能体模式」（ptc）预设：'
      + (typeof reason === 'string' && reason !== '' ? reason : selected.error?.message ?? '未知原因'),
    )
  }

  const actx = sessions.scope(sessionId)
  if (actx === undefined) {
    throw new Error('工作区会话的作用域不可用')
  }
  conversation.input.for(actx).setDraft(request.prompt)
}

/** Mount the bridge: listen for shell requests; reply on the same channel. */
export function apply(ctx: ClientCtxLike): void {
  const onMessage = (event: MessageEvent): void => {
    const data: unknown = event.data
    if (!isRequest(data)) return
    if (event.source !== window.parent) return
    void run(ctx, data).then(
      () => reply(data.requestId, { ok: true }),
      (error: unknown) => reply(data.requestId, { ok: false, error: messageOf(error) }),
    )
  }
  ctx.effect(() => {
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  })
}
