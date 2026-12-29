import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { schema, type Db } from './db/client.js'

/** The apps the owner has connected, what they did, and the way to cut one off. */

const { agentEvent, agentUse, oauthAccessToken, oauthClient, oauthConsent, oauthRefreshToken, project, user } = schema

const enabled = sql`coalesce(${oauthClient.disabled}, false) = false`

/**
 * May this app act as this person right now? Asked on every call, so a
 * disconnect works at once, even for a token that hasn't run out. A token from
 * before the current approval stays dead if the same app is approved again.
 */
export async function ownerBehind(db: Db, userId: string, clientId: string, issuedAt: number) {
  const [found] = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      twoFactorEnabled: user.twoFactorEnabled,
      approvedAt: oauthConsent.createdAt,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .innerJoin(user, eq(user.id, oauthConsent.userId))
    .where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId), enabled))
    .orderBy(desc(oauthConsent.createdAt))
    .limit(1)
  if (found?.role !== 'owner' || found.twoFactorEnabled !== true) return null
  // A token's time is in whole seconds.
  return issuedAt >= Math.floor(found.approvedAt.getTime() / 1000) ? found : null
}

export async function touch(db: Db, userId: string, clientId: string) {
  await db
    .insert(agentUse)
    .values({ userId, clientId })
    .onConflictDoUpdate({ target: [agentUse.userId, agentUse.clientId], set: { lastUsedAt: new Date() } })
}

export async function recordEvent(
  db: Db,
  userId: string,
  clientId: string,
  what: string,
  projectId: string | null = null,
) {
  await db.insert(agentEvent).values({ userId, clientId, what, projectId })
}

export async function connectedApps(db: Db, userId: string) {
  const rows = await db
    .select({
      clientId: oauthConsent.clientId,
      name: oauthClient.name,
      connectedAt: oauthConsent.createdAt,
      lastUsedAt: agentUse.lastUsedAt,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .leftJoin(agentUse, and(eq(agentUse.clientId, oauthConsent.clientId), eq(agentUse.userId, userId)))
    .where(and(eq(oauthConsent.userId, userId), enabled))
    .orderBy(desc(oauthConsent.createdAt))
  // One entry an app, however many approvals it holds.
  const seen = new Set<string>()
  return rows
    .filter((r) => !seen.has(r.clientId) && seen.add(r.clientId))
    .map((r) => ({ ...r, name: r.name || 'An app' }))
}

export function agentEvents(db: Db, userId: string, limit = 20) {
  return db
    .select({
      id: agentEvent.id,
      what: agentEvent.what,
      at: agentEvent.createdAt,
      projectId: agentEvent.projectId,
      projectName: project.name,
      clientName: project.clientName,
    })
    .from(agentEvent)
    .leftJoin(project, eq(project.id, agentEvent.projectId))
    .where(eq(agentEvent.userId, userId))
    .orderBy(desc(agentEvent.createdAt))
    .limit(limit)
}

/**
 * Removes the approval first, which stops the next call, then revokes the
 * tokens so none can be renewed. No transaction: Neon's HTTP driver has none.
 */
export async function disconnectApp(db: Db, userId: string, clientId: string) {
  await db.delete(oauthConsent).where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)))
  const now = new Date()
  await db
    .update(oauthRefreshToken)
    .set({ revoked: now })
    .where(
      and(
        eq(oauthRefreshToken.userId, userId),
        eq(oauthRefreshToken.clientId, clientId),
        isNull(oauthRefreshToken.revoked),
      ),
    )
  await db
    .update(oauthAccessToken)
    .set({ revoked: now })
    .where(
      and(
        eq(oauthAccessToken.userId, userId),
        eq(oauthAccessToken.clientId, clientId),
        isNull(oauthAccessToken.revoked),
      ),
    )
}
