import { initTRPC, TRPCError } from '@trpc/server'
import superjson from 'superjson'
import { z } from 'zod'
import { tellChanged } from './live.js'
import type { Deps } from './projects.js'

export interface SessionUser {
  id: string
  email: string
  role: 'owner' | 'client' | 'visitor'
  twoFactorEnabled: boolean
  signedInAt: Date
}

export interface Context {
  user: SessionUser | null
  deps: Deps
  /** Where the request came from, as the platform saw it. */
  ip?: string
}

/** The owner signs in again after this long. */
export const OWNER_SESSION_MS = 12 * 60 * 60 * 1000

const t = initTRPC.context<Context>().create({ transformer: superjson })

export const router = t.router
export const createCallerFactory = t.createCallerFactory
export const publicProcedure = t.procedure

/** Changes that show nothing new on the owner's page: words not sent yet, and downloads. */
const QUIET = new Set([
  'client.keep',
  'client.attach',
  'client.removeFile',
  'owner.file',
  'owner.exportDocument',
  'owner.draftDocument',
])
/** Nothing was done. Any other failure may come after something was stored. */
const NOTHING_DONE = new Set(['BAD_REQUEST', 'UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'PRECONDITION_FAILED'])

export const protectedProcedure = publicProcedure
  .use(({ ctx, next }) => {
    if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' })
    return next({ ctx: { user: ctx.user } })
  })
  // Every change to a project tells its open page, whoever made it: the client, the owner or their agent.
  .use(async ({ ctx, path, type, getRawInput, next }) => {
    const result = await next()
    if (type !== 'mutation' || !ctx.deps.live || QUIET.has(path)) return result
    if (!result.ok && NOTHING_DONE.has(result.error.code)) return result
    const changed = z.object({ id: z.uuid() }).safeParse(await getRawInput())
    if (changed.success) await tellChanged(ctx.deps.live, changed.data.id)
    return result
  })

export const ownerProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (ctx.user.role !== 'owner') throw new TRPCError({ code: 'FORBIDDEN' })
  if (!ctx.user.twoFactorEnabled) throw new TRPCError({ code: 'FORBIDDEN', message: 'Set up two-factor first.' })
  if (Date.now() - ctx.user.signedInAt.getTime() > OWNER_SESSION_MS) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Sign in again.' })
  }
  return next()
})
