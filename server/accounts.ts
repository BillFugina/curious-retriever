import { and, eq, ne } from 'drizzle-orm'
import { schema, type Db } from './db/client.js'

/**
 * Creates the accounts that nobody can sign up for: the one owner (no password
 * yet, they set it by email) and, outside production, a client to test with.
 */
export async function ensureAccounts(db: Db, source: NodeJS.ProcessEnv): Promise<void> {
  const owner = source.OWNER_EMAIL?.trim().toLowerCase()
  if (!owner) return

  await db
    .insert(schema.user)
    .values({ id: crypto.randomUUID(), name: 'Owner', email: owner, emailVerified: true, role: 'owner' })
    .onConflictDoUpdate({ target: schema.user.email, set: { role: 'owner' } })
  // There is one owner. If the address changes, the old account stops being it.
  await db
    .update(schema.user)
    .set({ role: 'visitor' })
    .where(and(eq(schema.user.role, 'owner'), ne(schema.user.email, owner)))

  const client = source.TEST_CLIENT_EMAIL?.trim().toLowerCase()
  if (client && client !== owner && source.VERCEL_ENV !== 'production') {
    await db
      .insert(schema.user)
      .values({ id: crypto.randomUUID(), name: 'Test client', email: client, emailVerified: true, role: 'client' })
      .onConflictDoNothing()
  }
}
