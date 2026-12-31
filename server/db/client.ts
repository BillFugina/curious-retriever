import { neon } from '@neondatabase/serverless'
import type { BatchItem } from 'drizzle-orm/batch'
import { drizzle as drizzleNeonHttp, type NeonHttpDatabase } from 'drizzle-orm/neon-http'
import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import pg from 'pg'
import * as schema from './schema.js'

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>

/** Neon's HTTP driver inside Vercel functions, node-postgres anywhere else (local, CI). */
export function createDb(url: string): Db {
  if (new URL(url).hostname.endsWith('.neon.tech')) {
    return drizzleNeonHttp({ client: neon(url), schema }) as unknown as Db
  }
  return drizzleNodePg({ client: new pg.Pool({ connectionString: url, max: 5 }), schema }) as unknown as Db
}

export type Write = BatchItem<'pg'>

/**
 * Stores several writes together or not at all. They are all made up first:
 * Neon's HTTP driver sends a transaction as one request, so none can depend on
 * what another one returns.
 */
export async function together(db: Db, writes: (tx: Db) => Write[]): Promise<void> {
  if ('batch' in db) {
    await (db as unknown as NeonHttpDatabase<typeof schema>).batch(writes(db) as [Write, ...Write[]])
  } else {
    await db.transaction(async (tx) => {
      for (const write of writes(tx)) await write
    })
  }
}

let cached: Db | undefined

export function db(): Db {
  if (!cached) {
    const url = process.env.DATABASE_URL
    if (!url) throw new Error('DATABASE_URL is not set')
    cached = createDb(url)
  }
  return cached
}

export { schema }
