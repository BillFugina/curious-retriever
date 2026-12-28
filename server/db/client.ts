import { neon } from '@neondatabase/serverless'
import { drizzle as drizzleNeonHttp } from 'drizzle-orm/neon-http'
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
