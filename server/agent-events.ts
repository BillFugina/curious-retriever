import { EventsExtension } from '@modelcontextprotocol/server/ext/events'
import { and, asc, eq, gt, inArray, max } from 'drizzle-orm'
import { z } from 'zod'
import type { AlertKind } from './alert-kinds.js'
import { schema, type Db } from './db/client.js'

/**
 * The same moments as MCP events, which the owner's agent asks for by polling.
 * An event carries ids and counts only. An agent may act on one while the owner
 * is away, so nothing a client typed goes in it.
 */

const { alert, project } = schema

/** How long an agent waits between asks. Longer than the database takes to sleep. */
export const POLL_MS = 10 * 60 * 1000
const PAGE = 50

async function since(db: Db, ownerId: string, kinds: AlertKind[], cursor: string | null) {
  const theirs = and(eq(project.ownerId, ownerId), inArray(alert.kind, kinds))
  const after = cursor === null ? NaN : Number(cursor)
  // A first ask, or a cursor that isn't ours, starts from now. Nothing old is replayed.
  if (!Number.isSafeInteger(after) || after < 0) {
    const [newest] = await db
      .select({ seq: max(alert.seq) })
      .from(alert)
      .innerJoin(project, eq(project.id, alert.projectId))
      .where(theirs)
    return { rows: [], cursor: String(newest?.seq ?? 0), more: false }
  }
  const found = await db
    .select({ seq: alert.seq, projectId: alert.projectId, kind: alert.kind, key: alert.key, at: alert.createdAt })
    .from(alert)
    .innerJoin(project, eq(project.id, alert.projectId))
    .where(and(theirs, gt(alert.seq, after)))
    .orderBy(asc(alert.seq))
    .limit(PAGE)
  return { rows: found, cursor: String(found.at(-1)?.seq ?? after), more: found.length === PAGE }
}

const REASONS: Partial<Record<AlertKind, 'questions' | 'sign_off' | 'trial_request'>> = {
  answer_needed: 'questions',
  sign_off_ready: 'sign_off',
  trial_request: 'trial_request',
}

export function ownerEvents(db: Db, ownerId: string) {
  const events = new EventsExtension({ pollSubscriptionTtlMs: 6 * POLL_MS })
  const pollOnly = { push: false } as const

  events.registerEvent('needs_input', {
    description:
      'Something is waiting on the owner: questions or disagreements to answer, a document to sign off, or someone who tried the app asking to be invited. Read a project with get_project, and requests with list_trial_requests.',
    payloadSchema: z.object({
      project_id: z.string(),
      reason: z.enum(['questions', 'sign_off', 'trial_request']),
      waiting: z.number(),
    }),
    delivery: pollOnly,
    async check(_ctx, _args, cursor) {
      const found = await since(db, ownerId, ['answer_needed', 'sign_off_ready', 'trial_request'], cursor)
      // One event a project and reason, however many records arrived at once.
      const grouped = new Map<string, (typeof found.rows)[number][]>()
      for (const row of found.rows) {
        const group = `${row.projectId} ${row.kind}`
        grouped.set(group, [...(grouped.get(group) ?? []), row])
      }
      return {
        events: [...grouped.values()].map((rows) => {
          const last = rows.at(-1)!
          return {
            eventId: `alert-${last.seq}`,
            timestamp: last.at.toISOString(),
            data: {
              project_id: last.projectId,
              reason: REASONS[last.kind] ?? ('sign_off' as const),
              waiting: rows.length,
            },
          }
        }),
        cursor: found.cursor,
        hasMore: found.more,
        nextPollMs: POLL_MS,
      }
    },
  })

  events.registerEvent('ready_to_build', {
    description: 'The owner signed a document off, so it is ready to build from. Fetch it with get_document.',
    payloadSchema: z.object({ project_id: z.string(), version: z.number() }),
    delivery: pollOnly,
    async check(_ctx, _args, cursor) {
      const found = await since(db, ownerId, ['ready_to_build'], cursor)
      return {
        events: found.rows.map((row) => ({
          eventId: `alert-${row.seq}`,
          timestamp: row.at.toISOString(),
          data: { project_id: row.projectId, version: Number(row.key) },
        })),
        cursor: found.cursor,
        hasMore: found.more,
        nextPollMs: POLL_MS,
      }
    },
  })

  return events
}
