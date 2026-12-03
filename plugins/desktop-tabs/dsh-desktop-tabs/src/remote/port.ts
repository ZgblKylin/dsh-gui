/**
 * Stable local tunnel ports for SSH tabs.
 *
 * Chromium keys `localStorage` by origin, and an SSH tab's origin is
 * `http://127.0.0.1:<localPort>`. A port picked by the operating system moves
 * on every connect, so the persistent partition holds the data under an origin
 * the next start never visits. Deriving the port from the connection id keeps
 * the origin — and with it the storage — stable across restarts.
 *
 * The derived range leaves out common development ports and the Windows
 * ephemeral range (49152+). Starting points are hashed, so different tabs land
 * on different ports instead of competing for one; a taken port only moves the
 * tab one candidate forward.
 */

import { findFreeLocalPort, isLoopbackPortFree } from './ports.ts'

/** Lowest port a derived candidate may use. */
export const STABLE_PORT_MIN = 41_000

/** Highest port a derived candidate may use. */
export const STABLE_PORT_MAX = 47_000

/** Derived candidates one allocation may probe before falling back to the OS. */
export const STABLE_PORT_ATTEMPTS = 8

/** Number of ports {@link STABLE_PORT_MIN}..{@link STABLE_PORT_MAX} spans. */
const STABLE_PORT_SPAN = STABLE_PORT_MAX - STABLE_PORT_MIN + 1

/**
 * 32-bit FNV-1a hash of one connection id.
 *
 * A tiny non-cryptographic hash is enough: the output only spreads tab ids over
 * the stable range, and being a pure function of the id is what makes the
 * derived port reproducible.
 * @param text - connection id, such as `ssh-WSL`.
 * @returns an unsigned 32-bit hash.
 */
export function fnv1a32(text: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x0100_0193) >>> 0
  }
  return hash >>> 0
}

/**
 * Deterministic port candidates for one connection id.
 *
 * The first candidate folds the id's FNV-1a hash into
 * {@link STABLE_PORT_MIN}..{@link STABLE_PORT_MAX}; later candidates walk the
 * range forward, wrapping at the top, so an occupied port costs only one step
 * and the whole sequence remains a pure function of the id.
 * @param connectionId - tab/connection id, such as `ssh-WSL`.
 * @param attempts - how many candidates to produce; clamped to the range size.
 * @returns the candidate ports in probe order.
 */
export function stablePortCandidates(
  connectionId: string,
  attempts: number = STABLE_PORT_ATTEMPTS,
): number[] {
  const base = fnv1a32(connectionId) % STABLE_PORT_SPAN
  const count = Math.min(Math.max(attempts, 0), STABLE_PORT_SPAN)
  const ports: number[] = []
  for (let step = 0; step < count; step += 1) ports.push(STABLE_PORT_MIN + ((base + step) % STABLE_PORT_SPAN))
  return ports
}

/** One tab's chosen local tunnel port. */
export interface LocalPortChoice {
  /** The loopback port the tunnel should bind. */
  readonly port: number
  /** True when the port came from the connection id rather than the OS. */
  readonly stable: boolean
}

/**
 * Replacement seams for {@link chooseLocalTunnelPort}, so allocation is
 * testable without opening real sockets.
 */
export interface LocalPortOptions {
  /** Whether a candidate can be bound right now; defaults to {@link isLoopbackPortFree}. */
  readonly probe?: (port: number) => Promise<boolean>
  /** Last-resort port source; defaults to {@link findFreeLocalPort}. */
  readonly fallback?: () => Promise<number>
  /** Candidates to probe before falling back; defaults to {@link STABLE_PORT_ATTEMPTS}. */
  readonly attempts?: number
}

/**
 * Choose one tab's local tunnel port, preferring its stable derived candidate.
 *
 * Candidates are probed in order and the first free one wins, so the tab keeps
 * the same origin across restarts. Only when every candidate is occupied does
 * the choice fall back to an OS-assigned port; the origin then changes, which
 * is why the caller reports the fallback as a warning in the tab log.
 * @param connectionId - tab/connection id, such as `ssh-WSL`.
 * @param options - probe/fallback seams and the candidate budget.
 * @returns the chosen port and whether it came from the stable derivation.
 */
export async function chooseLocalTunnelPort(
  connectionId: string,
  options: LocalPortOptions = {},
): Promise<LocalPortChoice> {
  const probe = options.probe ?? isLoopbackPortFree
  const fallback = options.fallback ?? findFreeLocalPort
  for (const port of stablePortCandidates(connectionId, options.attempts)) {
    if (await probe(port)) return { port, stable: true }
  }
  return { port: await fallback(), stable: false }
}
