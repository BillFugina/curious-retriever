import { initTRPC, TRPCError } from '@trpc/server'
import superjson from 'superjson'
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

export const protectedProcedure = publicProcedure.use(({ ctx, next }) => {
  if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' })
  return next({ ctx: { user: ctx.user } })
})

export const ownerProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (ctx.user.role !== 'owner') throw new TRPCError({ code: 'FORBIDDEN' })
  if (!ctx.user.twoFactorEnabled) throw new TRPCError({ code: 'FORBIDDEN', message: 'Set up two-factor first.' })
  if (Date.now() - ctx.user.signedInAt.getTime() > OWNER_SESSION_MS) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Sign in again.' })
  }
  return next()
})
