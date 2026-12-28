/**
 * Applies the SQL migrations in drizzle/, then creates the owner account. On
 * Vercel this runs in the build step, so each preview migrates its own Neon
 * branch before it goes live.
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { ensureAccounts } from '../server/accounts.js'
import { schema, type Db } from '../server/db/client.js'
import { migrationPlan } from './migrate-plan.js'

const plan = migrationPlan(process.env, process.argv)
if (plan.action === 'run') {
  const pool = new pg.Pool({ connectionString: plan.url, max: 1 })
  try {
    await migrate(drizzle({ client: pool }), { migrationsFolder: 'drizzle' })
    await ensureAccounts(drizzle({ client: pool, schema }) as unknown as Db, process.env)
    console.info('[migrate] database is up to date.')
  } finally {
    await pool.end()
  }
} else if (plan.action === 'skip') {
  console.info(plan.message)
} else {
  console.error(plan.message)
  process.exitCode = 1
}
