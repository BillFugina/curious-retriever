import { ownerProcedure, publicProcedure, router } from './trpc.js'

export const appRouter = router({
  me: publicProcedure.query(({ ctx }) =>
    ctx.user ? { email: ctx.user.email, role: ctx.user.role, twoFactorEnabled: ctx.user.twoFactorEnabled } : null,
  ),
  /** Placeholder for the owner's screens (step 6). Proves the owner-only lock. */
  ownerHome: ownerProcedure.query(() => ({ projects: 0 })),
})

export type AppRouter = typeof appRouter
