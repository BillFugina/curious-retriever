import { and, desc, eq } from 'drizzle-orm'
import { schema, type Db } from './db/client.js'
import type { Fixing } from './db/schema.js'
import type { ShownLine } from './app-summary.js'
import { ALL_KEYS, type Line, type PartKey } from './parts.js'

/** Reading the stored document. A version exists once its `prd` row does, which is stored with its parts. */

const { prd, prdPart } = schema

export interface StoredPart {
  key: PartKey
  lines: Line[]
  revision: number
  checkedAt: Date | null
  /** The client's unfinished correction. Never for the owner, the writer or the download. */
  draft: string
}

/** Said to be right, with no correction waiting. */
export const settled = (part: StoredPart) => Boolean(part.checkedAt && !part.draft)

export interface StoredDocument {
  version: number
  records: number
  /** For a list of changes: what the app did when it was written. Null for a requirements document. */
  app: ShownLine[] | null
  corrections: string[]
  /** The correction being made now. For the client alone, like the drafts. */
  fixing: Fixing | null
  made: string[]
  signedOffAt: Date | null
  createdAt: Date
  list: StoredPart[]
  /** Only the parts this kind of document has. */
  parts: Partial<Record<PartKey, Line[]>>
}

export async function versionsOf(db: Db, projectId: string): Promise<number[]> {
  const rows = await db.select({ version: prd.version }).from(prd).where(eq(prd.projectId, projectId))
  return rows.map((r) => r.version).sort((a, b) => a - b)
}

export async function documentVersion(db: Db, projectId: string, version: number): Promise<StoredDocument | undefined> {
  const [found] = await db
    .select()
    .from(prd)
    .where(and(eq(prd.projectId, projectId), eq(prd.version, version)))
  if (!found) return undefined
  const rows = await db
    .select({
      key: prdPart.key,
      lines: prdPart.lines,
      revision: prdPart.revision,
      checkedAt: prdPart.checkedAt,
    })
    .from(prdPart)
    .where(and(eq(prdPart.projectId, projectId), eq(prdPart.version, version)))
  const list = ALL_KEYS.flatMap((key) =>
    rows.filter((r) => r.key === key).map((r) => ({ ...r, draft: found.drafts[key] ?? '' })),
  )
  const parts = Object.fromEntries(list.map((p) => [p.key, p.lines]))
  return { ...found, list, parts }
}

export async function latestDocument(db: Db, projectId: string): Promise<StoredDocument | undefined> {
  const [found] = await db
    .select({ version: prd.version })
    .from(prd)
    .where(eq(prd.projectId, projectId))
    .orderBy(desc(prd.version))
    .limit(1)
  return found && documentVersion(db, projectId, found.version)
}
