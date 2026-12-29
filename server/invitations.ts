import type { BetterAuthPlugin } from 'better-auth'
import { APIError, createAuthEndpoint, formCsrfMiddleware } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { and, eq, gt, isNull, sql } from 'drizzle-orm'
import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { schema, type Db } from './db/client.js'

export const INVITATION_DAYS = 7

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

/** Makes a new link. Earlier ones keep working until `retireOlder`, so a failed email changes nothing. */
export async function issueInvitation(db: Db, projectId: string, userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url')
  await db.insert(schema.invitation).values({
    tokenHash: hashToken(token),
    projectId,
    userId,
    expiresAt: new Date(Date.now() + INVITATION_DAYS * 24 * 60 * 60 * 1000),
  })
  return token
}

/**
 * Removes the links made before this one, never a newer one: two sends that
 * overlap must not delete each other's link. The times are compared inside the
 * database, which keeps more digits than a JavaScript date.
 */
export async function retireOlder(db: Db, projectId: string, token: string) {
  const { invitation } = schema
  const madeAt = sql`(select ${invitation.createdAt} from ${invitation} where ${invitation.tokenHash} = ${hashToken(token)})`
  await db.delete(invitation).where(and(eq(invitation.projectId, projectId), sql`${invitation.createdAt} < ${madeAt}`))
}

export async function withdraw(db: Db, token: string) {
  await db.delete(schema.invitation).where(eq(schema.invitation.tokenHash, hashToken(token)))
}

const stillGood = (token: string) =>
  and(
    eq(schema.invitation.tokenHash, hashToken(token)),
    isNull(schema.invitation.usedAt),
    gt(schema.invitation.expiresAt, new Date()),
  )

/** What the invitation page says before anyone presses the button. */
export async function peekInvitation(db: Db, token: string) {
  const [found] = await db
    .select({
      projectName: schema.project.name,
      about: schema.project.about,
      kind: schema.project.kind,
      ownerName: schema.user.name,
    })
    .from(schema.invitation)
    .innerJoin(schema.project, eq(schema.project.id, schema.invitation.projectId))
    .innerJoin(schema.user, eq(schema.user.id, schema.project.ownerId))
    .where(stillGood(token))
  return found ?? null
}

/** Marks the link used in the same statement that checks it, so two presses can't both sign in. */
async function claimInvitation(db: Db, token: string) {
  const [claimed] = await db
    .update(schema.invitation)
    .set({ usedAt: new Date() })
    .where(stillGood(token))
    .returning({ userId: schema.invitation.userId, projectId: schema.invitation.projectId })
  return claimed
}

/**
 * POST /api/auth/invitation/accept: a button press on the invitation page trades
 * the emailed token for a session. A link scanner that only opens the page
 * can't use it up. It signs in clients and never the owner, because it asks for
 * no second factor.
 */
export function invitationSignIn(db: Db) {
  const gone = () => new APIError('BAD_REQUEST', { message: 'This invitation link has expired.' })
  return {
    id: 'invitation',
    endpoints: {
      acceptInvitation: createAuthEndpoint(
        '/invitation/accept',
        {
          method: 'POST',
          body: z.object({ token: z.string().min(20).max(100) }),
          // As on the other sign-in routes: another site can't make this browser sign in.
          use: [formCsrfMiddleware],
        },
        async (ctx) => {
          const claimed = await claimInvitation(db, ctx.body.token)
          if (!claimed) throw gone()
          const [client] = await db.select().from(schema.user).where(eq(schema.user.id, claimed.userId))
          if (!client || client.role !== 'client' || client.twoFactorEnabled) throw gone()
          const user = await ctx.context.internalAdapter.findUserById(client.id)
          if (!user) throw gone()
          // The session hook in auth.ts refuses the owner a second time here.
          const session = await ctx.context.internalAdapter.createSession(user.id)
          if (!session) throw gone()
          await setSessionCookie(ctx, { session, user })
          return ctx.json({ projectId: claimed.projectId })
        },
      ),
    },
  } satisfies BetterAuthPlugin
}
