import { and, asc, count, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import { coverage, topicsAsked, topicsShown, type Topic } from './agent/state.js'
import type { ProjectKind } from './app-summary.js'
import { schema, type Db } from './db/client.js'

/** Where every project of the owner's stands, for the cards on "Your projects" and for their agent. */

const { project, trial, interview, interviewTopic, interviewItem, exchange, prd, prdPart, projectTopic, existingApp } =
  schema

export interface ListedProject {
  id: string
  name: string
  kind: ProjectKind
  clientName: string
  clientEmail: string
  createdAt: Date
  invitedAt: Date | null
  openedAt: Date | null
  /** When the client last did anything here. */
  clientSeenAt: Date | null
  interview: 'none' | 'open' | 'finished'
  lastAnsweredAt: Date | null
  /** Topics covered, and those left open, out of all that are in play. */
  topics: { covered: number; open: number; total: number }
  /** Open questions and disagreements the owner can settle. */
  toSortOut: number
  /** This round's document, once it is written, and how many of its parts the client has said are right. */
  document: { checked: number; total: number; signedOffAt: Date | null } | null
  /** For changes to an app: a summary of it is waiting for the owner's yes. */
  appToCheck: boolean
}

/** Newest first. It asks the database the same three things however many projects there are. */
export async function listProjects(db: Db, ownerId: string): Promise<ListedProject[]> {
  const asked = db
    .select({
      projectId: exchange.projectId,
      questions: count().as('questions'),
      lastAnsweredAt: sql`max(${exchange.answeredAt}) filter (where ${exchange.answer} is not null)`
        .mapWith(exchange.answeredAt)
        .as('last_answered_at'),
    })
    .from(exchange)
    .groupBy(exchange.projectId)
    .as('asked')
  const unsettled = db
    .select({ projectId: interviewItem.projectId, items: count().as('items') })
    .from(interviewItem)
    .where(and(eq(interviewItem.closed, false), inArray(interviewItem.kind, ['conflict', 'question'])))
    .groupBy(interviewItem.projectId)
    .as('unsettled')
  const document = db
    .select({
      projectId: prd.projectId,
      version: prd.version,
      signedOffAt: prd.signedOffAt,
      parts: count().as('parts'),
      // As `settled` has it: said to be right, with no correction waiting. Only whether there is one is read.
      checked:
        sql`count(*) filter (where ${prdPart.checkedAt} is not null and coalesce(${prd.drafts}->>${prdPart.key}, '') = '')`
          .mapWith(Number)
          .as('checked_parts'),
    })
    .from(prd)
    .innerJoin(prdPart, and(eq(prdPart.projectId, prd.projectId), eq(prdPart.version, prd.version)))
    .groupBy(prd.projectId, prd.version)
    .as('document')

  const rows = await db
    .select({
      id: project.id,
      name: project.name,
      kind: project.kind,
      clientName: project.clientName,
      clientEmail: project.clientEmail,
      createdAt: project.createdAt,
      invitedAt: project.invitedAt,
      openedAt: project.openedAt,
      clientSeenAt: project.clientSeenAt,
      status: interview.status,
      questions: sql<number | null>`${asked.questions}`,
      lastAnsweredAt: asked.lastAnsweredAt,
      toSortOut: sql<number | null>`${unsettled.items}`,
      version: document.version,
      signedOffAt: document.signedOffAt,
      parts: sql<number | null>`${document.parts}`,
      checked: sql<number | null>`${document.checked}`,
      appToCheck: sql<boolean>`${existingApp.summary} is not null and ${existingApp.checkedAt} is null`,
    })
    .from(project)
    .leftJoin(trial, and(eq(trial.projectId, project.id), ne(trial.status, 'approved')))
    .leftJoin(interview, eq(interview.projectId, project.id))
    .leftJoin(asked, eq(asked.projectId, project.id))
    .leftJoin(unsettled, eq(unsettled.projectId, project.id))
    .leftJoin(document, and(eq(document.projectId, project.id), eq(document.version, interview.round)))
    .leftJoin(existingApp, eq(existingApp.projectId, project.id))
    .where(and(eq(project.ownerId, ownerId), isNull(trial.id)))
    .orderBy(desc(project.createdAt))
  if (!rows.length) return []

  const ids = rows.map((r) => r.id)
  const stored = await db
    .select({
      projectId: interviewTopic.projectId,
      ref: interviewTopic.ref,
      title: interviewTopic.title,
      status: interviewTopic.status,
    })
    .from(interviewTopic)
    .where(inArray(interviewTopic.projectId, ids))
    .orderBy(asc(interviewTopic.position))
  const wanted = await db
    .select({ projectId: projectTopic.projectId, text: projectTopic.text })
    .from(projectTopic)
    .where(inArray(projectTopic.projectId, ids))
    .orderBy(asc(projectTopic.createdAt))
  const storedFor = byProject(stored)
  const wantedFor = byProject(wanted)

  return rows.map(({ status, questions, toSortOut, version, signedOffAt, parts, checked, ...row }) => {
    const ownerTopics = (wantedFor.get(row.id) ?? []).map((t) => t.text)
    const topics: Topic[] = topicsAsked(storedFor.get(row.id) ?? [], ownerTopics).topics
    return {
      ...row,
      interview: status && questions ? status : 'none',
      topics: coverage(topicsShown(topics, ownerTopics, row.kind)),
      toSortOut: Number(toSortOut ?? 0),
      document: version === null ? null : { checked: Number(checked), total: Number(parts), signedOffAt },
    }
  })
}

function byProject<T extends { projectId: string }>(rows: T[]) {
  const groups = new Map<string, T[]>()
  for (const row of rows) groups.set(row.projectId, [...(groups.get(row.projectId) ?? []), row])
  return groups
}
