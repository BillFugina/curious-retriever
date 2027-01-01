/** How the project page's event stream from Ably reacts when it fails. */

/** Failures in a row before the page stops listening until it is shown again. */
export const MAX_STREAM_FAILURES = 6
/** A stream has to stay up this long for the next failure to count as the first. */
export const STREAM_STABLE_MS = 30_000
const BASE_BACKOFF_MS = 2_000
const MAX_BACKOFF_MS = 60_000

/**
 * - `renew`: the token ran out, so connect with a fresh one.
 * - `stop`: Ably refused for good (bad key, no permission). Asking again only repeats it.
 * - `retry`: anything else, such as a dropped connection. Wait, then try again.
 */
export type StreamErrorAction = 'renew' | 'stop' | 'retry'

/** Reads an Ably error event's data, which is JSON with a numeric `code`, if there is any. */
export function streamErrorAction(data: unknown): StreamErrorAction {
  const code = ablyErrorCode(data)
  if (code === undefined) return 'retry'
  if (code >= 40140 && code < 40150) return 'renew'
  // Other 401xx codes, such as a connection limit, can clear up.
  if ((code >= 40100 && code < 40110) || (code >= 40160 && code < 40170) || code === 40300) return 'stop'
  return 'retry'
}

/** The wait before retry number `failures`: 2s, 4s, 8s and so on up to a minute, give or take a quarter. */
export function backoffMs(failures: number, random: () => number = Math.random): number {
  const base = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.max(0, failures - 1))
  return Math.round(base * (0.75 + random() * 0.5))
}

function ablyErrorCode(data: unknown): number | undefined {
  if (typeof data !== 'string' || data === '') return undefined
  try {
    const parsed = JSON.parse(data) as { code?: unknown; error?: { code?: unknown } }
    const code = parsed.code ?? parsed.error?.code
    return typeof code === 'number' ? code : undefined
  } catch {
    return undefined
  }
}
