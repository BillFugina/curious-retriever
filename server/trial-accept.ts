import type { BetterAuthPlugin } from 'better-auth'
import { APIError, createAuthEndpoint, formCsrfMiddleware } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { and, eq, gt, isNull, ne } from 'drizzle-orm'
import { z } from 'zod'
import { schema, type Db } from './db/client.js'
import type { Env } from './env.js'
import { hashToken } from './invitations.js'
import { ownerAccount, startedToday, trialDailyOf, trialHash, trialsBlocked } from './trial-store.js'

/**
 * POST /api/auth/trial/accept: a button press on the start page trades the
 * emailed token for an account, a trial project and a session. It's the only
 * way a stranger gets an account.
 */

const { project, trial, trialLink, user } = schema

const refuse = (message: string) => new APIError('BAD_REQUEST', { message })
const gone = () => refuse('This link has expired. Ask for a new one.')

const BLOCKED = {
  closed: 'Trials are closed right now.',
  full: 'No more tries today. Come back tomorrow.',
}

/** The person's trial: the one they already started, or a new one. */
async function openTrial(db: Db, env: Env, address: string): Promise<{ userId: string; projectId: string }> {
  const [account] = await db.select().from(user).where(eq(user.email, address))
  if (account) {
    const signIn = 'You already have an account. Sign in from the front page.'
    if (account.role !== 'visitor' || account.twoFactorEnabled) throw refuse(signIn)
    const [started] = await db
      .select({ projectId: project.id })
      .from(trial)
      .innerJoin(project, eq(project.id, trial.projectId))
      .where(and(eq(project.clientId, account.id), ne(trial.status, 'approved')))
    if (started) return { userId: account.id, projectId: started.projectId }
  }

  const blocked = await trialsBlocked(db, env)
  if (blocked) throw refuse(BLOCKED[blocked])
  const owner = await ownerAccount(db)
  if (!owner) throw refuse(BLOCKED.closed)

  const [row] = await db
    .insert(trial)
    .values({ emailHash: trialHash(env, address) })
    .onConflictDoNothing()
    .returning({ id: trial.id })
  if (!row) throw refuse('There is one try for each email address.')

  // No transaction on Neon's HTTP driver, so a failure is undone by hand.
  let projectId: string | undefined
  try {
    // Counted again with this one in: of several presses at once for the last place, the one that counts
    // last sees them all, so the day's limit holds. At worst they are all turned away.
    if ((await startedToday(db)) > trialDailyOf(env)) throw refuse(BLOCKED.full)
    await db
      .insert(user)
      .values({ id: crypto.randomUUID(), name: '', email: address, emailVerified: true, role: 'visitor' })
      .onConflictDoNothing()
    const [visitor] = await db.select().from(user).where(eq(user.email, address))
    const now = new Date()
    const [made] = await db
      .insert(project)
      .values({
        ownerId: owner.id,
        name: '',
        clientName: '',
        clientEmail: address,
        clientId: visitor!.id,
        invitedAt: now,
        openedAt: now,
        clientSeenAt: now,
        remind: false,
      })
      .returning({ id: project.id })
    projectId = made!.id
    await db.update(trial).set({ projectId }).where(eq(trial.id, row.id))
    return { userId: visitor!.id, projectId }
  } catch (error) {
    await db.delete(trial).where(eq(trial.id, row.id))
    if (projectId) await db.delete(project).where(eq(project.id, projectId))
    throw error
  }
}

export function trialSignIn(db: Db, env: Env) {
  return {
    id: 'trial',
    endpoints: {
      acceptTrial: createAuthEndpoint(
        '/trial/accept',
        {
          method: 'POST',
          body: z.object({ token: z.string().min(20).max(100) }),
          // As on the other sign-in routes: another site can't make this browser sign in.
          use: [formCsrfMiddleware],
        },
        async (ctx) => {
          // Marked used in the statement that checks it, so two presses can't both start one.
          const [claimed] = await db
            .update(trialLink)
            .set({ usedAt: new Date() })
            .where(
              and(
                eq(trialLink.tokenHash, hashToken(ctx.body.token)),
                isNull(trialLink.usedAt),
                gt(trialLink.expiresAt, new Date()),
              ),
            )
            .returning({ email: trialLink.email })
          if (!claimed) throw gone()
          const { userId, projectId } = await openTrial(db, env, claimed.email)
          const found = await ctx.context.internalAdapter.findUserById(userId)
          if (!found) throw gone()
          // The session hook in auth.ts refuses the owner a second time here.
          const session = await ctx.context.internalAdapter.createSession(found.id)
          if (!session) throw gone()
          await setSessionCookie(ctx, { session, user: found })
          return ctx.json({ projectId })
        },
      ),
    },
  } satisfies BetterAuthPlugin
}
