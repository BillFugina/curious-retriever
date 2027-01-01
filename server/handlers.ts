import { fetchRequestHandler } from '@trpc/server/adapters/fetch'
import { anthropicModel, DEFAULT_EFFORT, DEFAULT_MODEL } from './agent/model.js'
import { dailyRun } from './alerts.js'
import { auth } from './auth.js'
import { db } from './db/client.js'
import { emailSender } from './email/email.js'
import { env, type Env } from './env.js'
import { ablyLiveUpdates } from './live.js'
import { mcpRequest } from './mcp.js'
import type { Deps } from './projects.js'
import { appRouter } from './router.js'
import type { Context, SessionUser } from './trpc.js'

/** Web-standard handlers, shared by the Vercel functions in api/ and the local dev server. */

function interviewModel(config: Env) {
  if (!config.ANTHROPIC_API_KEY) return undefined
  return anthropicModel({
    apiKey: config.ANTHROPIC_API_KEY,
    model: config.INTERVIEW_MODEL ?? DEFAULT_MODEL,
    effort: config.INTERVIEW_EFFORT ?? DEFAULT_EFFORT,
  })
}

export async function handleAuth(request: Request): Promise<Response> {
  try {
    return await auth().handler(request)
  } catch (error) {
    console.error('[auth] request failed:', error)
    return Response.json({ message: 'Sign-in is not working on the server right now.' }, { status: 500 })
  }
}

function liveUpdates(config: Env) {
  if (!config.ABLY_API_KEY) return undefined
  try {
    return ablyLiveUpdates(config.ABLY_API_KEY, config.ABLY_URL)
  } catch (error) {
    // Everything else works without it.
    console.error('[live] ABLY_API_KEY is set but unusable:', error)
    return undefined
  }
}

function appDeps(): Deps {
  const config = env()
  const model = interviewModel(config)
  return { db: db(), env: config, email: emailSender(config), model, live: liveUpdates(config) }
}

export async function handleMcp(request: Request): Promise<Response> {
  try {
    return await mcpRequest(auth(), appDeps(), request)
  } catch (error) {
    console.error('[mcp] request failed:', error)
    const failed = { code: -32603, message: 'The connection is not working on the server right now.' }
    return Response.json({ jsonrpc: '2.0', error: failed, id: null }, { status: 500 })
  }
}

/** The daily run, started by Vercel (vercel.json). */
export async function handleCron(request: Request): Promise<Response> {
  try {
    const deps = appDeps()
    const secret = deps.env.CRON_SECRET
    if (secret && request.headers.get('authorization') !== `Bearer ${secret}`) {
      return Response.json({ ok: false }, { status: 401 })
    }
    const { failed } = await dailyRun(deps)
    return Response.json({ ok: failed === 0 }, { status: failed ? 500 : 200 })
  } catch (error) {
    console.error('[cron] failed:', error)
    return Response.json({ ok: false }, { status: 500 })
  }
}

async function createContext(request: Request): Promise<Context> {
  const found = await auth().api.getSession({ headers: request.headers })
  const deps = appDeps()
  // Vercel sets this header itself, so a caller can't choose it.
  const ip = request.headers.get('x-real-ip') ?? undefined
  if (!found) return { user: null, deps, ip }
  return {
    deps,
    ip,
    user: {
      id: found.user.id,
      email: found.user.email,
      role: found.user.role as SessionUser['role'],
      twoFactorEnabled: found.user.twoFactorEnabled === true,
      signedInAt: found.session.createdAt,
    },
  }
}

export function handleTrpc(request: Request): Promise<Response> {
  return fetchRequestHandler({
    endpoint: '/api/trpc',
    req: request,
    router: appRouter,
    createContext: () => createContext(request),
    onError({ path, error }) {
      if (error.code === 'INTERNAL_SERVER_ERROR') console.error(`[trpc] ${path ?? '?'}:`, error)
    },
  })
}
