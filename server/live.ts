/**
 * Live updates for the owner's open project page: when a project changes, the server tells Ably,
 * and the page reads it again. Nothing polls.
 *
 * Messages carry no project data, only "something changed". The page reads through tRPC, which
 * checks whose project it is, so a channel can give away nothing but timing.
 */
export interface LiveUpdates {
  /** Tells whoever has this project open to read it again. Never throws. */
  publishChange(projectId: string): Promise<void>
  /** A token that can only listen to this one project. Throws when none could be had. */
  subscribeToken(projectId: string, clientId: string): Promise<LiveToken>
}

export interface LiveToken {
  /** Where the browser opens its event stream. */
  url: string
  channel: string
  token: string
  /** When the token stops working, in ms since the epoch. */
  expires: number
}

/** One channel per project. The Ably key is limited to `project:*`. */
export const projectChannel = (projectId: string) => `project:${projectId}`

const ABLY_URL = 'https://main.realtime.ably.net'
const TOKEN_TTL_MS = 60 * 60 * 1000
const TIMEOUT_MS = 3000
/** Who the server publishes as. Ably can be set to refuse anyone who doesn't say. */
export const SERVER_CLIENT_ID = 'curious-retriever-server'

/** Ably over its REST API with plain fetch. The key stays on the server. */
export function ablyLiveUpdates(apiKey: string, url = ABLY_URL, fetchImpl: typeof fetch = fetch): LiveUpdates {
  const colon = apiKey.indexOf(':')
  if (colon <= 0) throw new Error('ABLY_API_KEY should look like appId.keyId:secret')
  const keyName = apiKey.slice(0, colon)
  const headers = {
    Authorization: `Basic ${Buffer.from(apiKey).toString('base64')}`,
    'Content-Type': 'application/json',
  }

  const post = async (path: string, body: unknown, more: Record<string, string> = {}) => {
    const response = await fetchImpl(`${url}${path}`, {
      method: 'POST',
      headers: { ...headers, ...more },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`Ably said HTTP ${response.status}`)
    return response
  }

  return {
    async publishChange(projectId) {
      try {
        await post(
          `/channels/${encodeURIComponent(projectChannel(projectId))}/messages`,
          { name: 'changed', clientId: SERVER_CLIENT_ID },
          // Basic auth names a client with this header, in Base64.
          { 'X-Ably-ClientId': Buffer.from(SERVER_CLIENT_ID).toString('base64') },
        )
      } catch (error) {
        // A page left unrefreshed isn't worth failing the change that was just made.
        console.error('[live] publish failed:', error)
      }
    },

    async subscribeToken(projectId, clientId) {
      const channel = projectChannel(projectId)
      const response = await post(`/keys/${encodeURIComponent(keyName)}/requestToken`, {
        keyName,
        timestamp: Date.now(),
        ttl: TOKEN_TTL_MS,
        clientId,
        capability: JSON.stringify({ [channel]: ['subscribe'] }),
      })
      const { token, expires } = (await response.json()) as { token?: unknown; expires?: unknown }
      if (typeof token !== 'string' || typeof expires !== 'number') throw new Error('Ably sent no token')
      return { url, channel, token, expires }
    },
  }
}

/**
 * Lets a publish finish after the response has gone, so a slow Ably never holds up a change. On
 * Vercel this hands it to the function's waitUntil, found where @vercel/functions finds it.
 * Elsewhere it simply waits, no longer than the timeout.
 */
export function afterResponse(task: Promise<void>): Promise<void> {
  const holder = (globalThis as Record<symbol, unknown>)[Symbol.for('@vercel/request-context')] as
    { get?: () => { waitUntil?: (promise: Promise<unknown>) => void } | undefined } | undefined
  const waitUntil = holder?.get?.()?.waitUntil
  if (!waitUntil) return task
  waitUntil(task)
  return Promise.resolve()
}

/** Says a project changed, if live updates are on. */
export const tellChanged = (live: LiveUpdates | undefined, projectId: string) =>
  live ? afterResponse(live.publishChange(projectId)) : Promise.resolve()
