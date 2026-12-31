import { getTableName, is, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { PgTable } from 'drizzle-orm/pg-core'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'
import { ensureAccounts } from '../server/accounts.js'
import { schema, type Db } from '../server/db/client.js'
import { parseEnv, type Env } from '../server/env.js'
import { throwaway } from './throwaway.js'

/**
 * The one way a test reaches a database: lint keeps the driver out of the test
 * files. The app's own DATABASE_URL is never read, and vitest.config.ts blanks it.
 */

export const OWNER = 'owner@example.com'

/** The sign-in library makes these once and remembers them, so it would fail if they went. */
const kept: unknown[] = [schema.jwks, schema.oauthResource]
const emptied = Object.values(schema)
  .flatMap((table) => (is(table, PgTable) && !kept.includes(table) ? [`"${getTableName(table)}"`] : []))
  .join(', ')

interface TestDatabase {
  db: Db
  env: Env
  /** For a test that needs a connection of its own. */
  pool: pg.Pool
  /**
   * Calls `see` with every statement just before it is sent, until the test is over. When it throws, the statement
   * isn't sent, as when the server is cut off there. The start and end of a transaction don't count.
   */
  watch: (see: (statement: string) => void) => void
}

/**
 * A suite that needs Postgres. Each test starts with empty tables and
 * the owner's account. Skipped when TEST_DATABASE_URL isn't set, except in CI,
 * where that would pass without testing anything.
 */
export function withDatabase(name: string, suite: (database: TestDatabase) => void) {
  if (!process.env.TEST_DATABASE_URL && !process.env.CI) {
    describe.skip(name, () => it('needs TEST_DATABASE_URL', () => {}))
    return
  }
  const url = throwaway('TEST_DATABASE_URL', ['test'])
  describe(name, () => {
    const pool = new pg.Pool({ connectionString: url })
    let see: ((statement: string) => void) | undefined
    const logQuery = (statement: string) => {
      if (!/^(begin|commit|rollback)/.test(statement)) see?.(statement)
    }
    const db = drizzle({ client: pool, schema, logger: { logQuery } }) as unknown as Db
    beforeAll(() => migrate(drizzle({ client: pool }), { migrationsFolder: 'drizzle' }))
    beforeEach(async () => {
      see = undefined
      await db.execute(sql.raw(`truncate ${emptied}`))
      await ensureAccounts(db, { OWNER_EMAIL: OWNER })
    })
    afterAll(() => pool.end())
    suite({
      db,
      pool,
      watch: (next) => (see = next),
      env: parseEnv({ DATABASE_URL: url, BETTER_AUTH_SECRET: 'x'.repeat(40), OWNER_EMAIL: OWNER }),
    })
  })
}
