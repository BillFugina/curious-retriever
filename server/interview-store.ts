import { TRPCError } from '@trpc/server'
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, max, not, or, sql } from 'drizzle-orm'
import { isRequired, type State } from './agent/state.js'
import { schema, together, type Db, type Write } from './db/client.js'
import { agentContext, clientProject, type Deps } from './projects.js'
import { addTrialSpend, monthSpentUsd, trialBudgetOf, trialMonthlyOf, trialOf } from './trial-store.js'

/** What the interview has stored, its lock and its money. For anything that works on an interview. */

const { interview, interviewSession, interviewTopic, interviewItem, exchange, attachment } = schema

/** Just longer than the function may run (vercel.json), so a killed turn frees the project. */
export const BUSY_MS = 310 * 1000
export const DEFAULT_BUDGET_USD = 10

/** Stands as the answer to a question set aside that the client still couldn't answer. */
export const LEFT_OPEN = 'Not sure. Left open.'

export const refuse = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message })
export const budgetOf = (deps: Deps) => deps.env.INTERVIEW_BUDGET_USD ?? DEFAULT_BUDGET_USD

export type Project = Omit<Awaited<ReturnType<typeof clientProject>>, 'firstOpen'> & { trial?: boolean }
export type Row = typeof interview.$inferSelect
export type Session = typeof interviewSession.$inferSelect
export type Exchange = typeof exchange.$inferSelect
export type Context = Awaited<ReturnType<typeof agentContext>>

/** Whether there is no money left for another call: the project's own, or for a trial, the month's for all trials. */
export async function spentUp(deps: Deps, row: Row, trial?: boolean) {
  if (!trial) return row.costMicros >= budgetOf(deps) * 1e6
  return row.costMicros >= trialBudgetOf(deps.env) * 1e6 || (await monthSpentUsd(deps.db)) >= trialMonthlyOf(deps.env)
}

export async function interviewRow(deps: Deps, projectId: string): Promise<Row | undefined> {
  const [row] = await deps.db.select().from(interview).where(eq(interview.projectId, projectId))
  return row
}

/**
 * The newest session, and the questions that still matter: the newest one,
 * those set aside that are still waiting, and the answers to such questions
 * that the interviewer hasn't read yet. In the order they were asked.
 */
export async function latest(deps: Deps, projectId: string) {
  const [session] = await deps.db
    .select()
    .from(interviewSession)
    .where(eq(interviewSession.projectId, projectId))
    .orderBy(desc(interviewSession.number))
    .limit(1)
  const newest = deps.db
    .select({ number: max(exchange.number) })
    .from(exchange)
    .where(eq(exchange.projectId, projectId))
  const isWaiting = and(isNotNull(exchange.setAsideAt), isNull(exchange.answer))
  const found = await deps.db
    .select()
    .from(exchange)
    .where(
      and(eq(exchange.projectId, projectId), or(eq(exchange.number, newest), isWaiting, eq(exchange.late, 'unread'))),
    )
    .orderBy(asc(exchange.number))
  return {
    session,
    asked: found.at(-1),
    waiting: found.filter((e) => e.setAsideAt && e.answer === null),
    unread: found.filter((e) => e.late === 'unread' && e.answer !== null),
  }
}

export const theQuestion = (projectId: string, number: number) =>
  and(eq(exchange.projectId, projectId), eq(exchange.number, number))
export const theQuestions = (projectId: string, some: { number: number }[]) =>
  and(
    eq(exchange.projectId, projectId),
    inArray(
      exchange.number,
      some.map((e) => e.number),
    ),
  )

export const filesFor = async (deps: Deps, projectId: string, some: { number: number }[]) =>
  some.length
    ? deps.db
        .select({ id: attachment.id, name: attachment.name, number: attachment.exchangeNumber })
        .from(attachment)
        .where(
          and(
            eq(attachment.projectId, projectId),
            inArray(
              attachment.exchangeNumber,
              some.map((e) => e.number),
            ),
          ),
        )
        // By question, as `came_back_to` lists them: a picture doesn't carry its name.
        .orderBy(asc(attachment.exchangeNumber), asc(attachment.createdAt))
    : []

/** The names of the files the client has sent, with those of the answer being taken in. Never one still unsent. */
export async function sentFiles(deps: Deps, projectId: string, answering?: number) {
  const sent = await deps.db
    .select({ name: attachment.name })
    .from(attachment)
    .innerJoin(
      exchange,
      and(eq(exchange.projectId, attachment.projectId), eq(exchange.number, attachment.exchangeNumber)),
    )
    .where(
      and(
        eq(attachment.projectId, projectId),
        or(isNotNull(exchange.answer), answering === undefined ? undefined : eq(exchange.number, answering)),
      ),
    )
    .orderBy(asc(attachment.createdAt))
  return sent.map((f) => f.name)
}

/** The topics as they stand for an owner who has asked for these, and which of them that brought back. */
export async function loadTopics(deps: Deps, projectId: string, ownerTopics: string[]) {
  const stored = await deps.db
    .select({ ref: interviewTopic.ref, title: interviewTopic.title, status: interviewTopic.status })
    .from(interviewTopic)
    .where(eq(interviewTopic.projectId, projectId))
    .orderBy(asc(interviewTopic.position))
  const back = new Set<string>()
  const topics = stored.map((t) => {
    const required = isRequired(t.title, ownerTopics)
    // The owner can ask for a topic after it was skipped. Then it's back, and the reason no longer holds.
    if (!required || t.status !== 'skipped') return { ...t, required }
    back.add(t.ref)
    return { ...t, required, status: 'todo' as const }
  })
  return { topics, back }
}

/** What is on record. It goes by the project's context, for whoever has loaded that already. */
export async function loadState(deps: Deps, project: Project, context?: Context): Promise<State> {
  const { topics: ownerTopics } = context ?? (await agentContext(deps.db, project.id))
  const { topics, back } = await loadTopics(deps, project.id, ownerTopics)
  const rows = await deps.db
    .select({
      ref: interviewItem.ref,
      topicRef: interviewItem.topicRef,
      kind: interviewItem.kind,
      text: interviewItem.text,
      priority: interviewItem.priority,
      closed: interviewItem.closed,
    })
    .from(interviewItem)
    .where(eq(interviewItem.projectId, project.id))
    .orderBy(asc(interviewItem.position))
  const items = rows.map((i) => (i.kind === 'skipped' && back.has(i.topicRef) ? { ...i, closed: true } : i))
  return { clientName: project.clientName, projectName: project.name, topics, items }
}

/** Puts it all on record, to be stored along with something else. */
export function stateWrites(tx: Db, projectId: string, { topics, items, clientName, projectName }: State): Write[] {
  const { project } = schema
  const writes: Write[] = [
    // Fills a name the owner left blank, and never replaces one.
    tx
      .update(project)
      .set({
        clientName: sql`coalesce(nullif(${project.clientName}, ''), ${clientName})`,
        name: sql`coalesce(nullif(${project.name}, ''), ${projectName})`,
      })
      .where(eq(project.id, projectId)),
  ]
  if (topics.length) {
    const rows = topics.map(({ ref, title, status }, position) => ({ ref, title, status, projectId, position }))
    writes.push(
      tx
        .insert(interviewTopic)
        .values(rows)
        .onConflictDoUpdate({
          target: [interviewTopic.projectId, interviewTopic.ref],
          set: { status: sql`excluded.status` },
        }),
    )
  }
  if (items.length) {
    writes.push(
      tx
        .insert(interviewItem)
        .values(items.map((i, position) => ({ ...i, projectId, position })))
        .onConflictDoUpdate({
          target: [interviewItem.projectId, interviewItem.ref],
          set: { kind: sql`excluded.kind`, closed: sql`excluded.closed` },
        }),
    )
  }
  return writes
}

export const saveState = (deps: Deps, projectId: string, state: State) =>
  together(deps.db, (tx) => stateWrites(tx, projectId, state))

/** Runs `work` alone: a second call for the same project is turned away until this one ends. */
export async function alone<T>(deps: Deps, projectId: string, work: (row: Row) => Promise<T>): Promise<T> {
  const busyUntil = new Date(Date.now() + BUSY_MS)
  const [row] = await deps.db
    .insert(interview)
    .values({ projectId, busyUntil })
    .onConflictDoUpdate({
      target: interview.projectId,
      set: { busyUntil },
      setWhere: or(isNull(interview.busyUntil), lt(interview.busyUntil, new Date())),
    })
    .returning()
  if (!row) throw new TRPCError({ code: 'CONFLICT', message: 'Still working on your last step. Give it a moment.' })
  try {
    return await work(row)
  } finally {
    await deps.db.update(interview).set({ busyUntil: null }).where(eq(interview.projectId, projectId))
  }
}

export async function spend(deps: Deps, projectId: string, costUsd: number) {
  await deps.db
    .update(interview)
    .set({ costMicros: sql`${interview.costMicros} + ${Math.ceil(costUsd * 1e6)}` })
    .where(eq(interview.projectId, projectId))
  if (await trialOf(deps.db, projectId)) await addTrialSpend(deps.db, costUsd)
}

/** How many questions they have answered. One left open isn't one of them: only that stays marked as set aside. */
export async function answersGiven(deps: Deps, projectId: string) {
  const leftOpen = and(isNotNull(exchange.setAsideAt), eq(exchange.answer, LEFT_OPEN))!
  const [found] = await deps.db
    .select({ n: count() })
    .from(exchange)
    .where(and(eq(exchange.projectId, projectId), isNotNull(exchange.answer), not(leftOpen)))
  return found!.n
}

/** Everything the client has answered, with the answer this turn carries, which isn't stored yet. */
export async function transcriptFor(deps: Deps, projectId: string, current?: { question: string; answer: string }) {
  const rows = await deps.db
    .select({ question: exchange.question, answer: exchange.answer })
    .from(exchange)
    .where(and(eq(exchange.projectId, projectId), sql`${exchange.answer} is not null`))
    .orderBy(asc(exchange.number))
  const earlier = rows.map((e) => ({ question: e.question, answer: e.answer! }))
  return current ? [...earlier, current] : earlier
}
