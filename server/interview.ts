import { TRPCError } from '@trpc/server'
import { and, asc, count, desc, eq, inArray, isNull, lt, notExists, or, sql, sum } from 'drizzle-orm'
import type { z } from 'zod'
import type { ProjectKind, ShownLine } from './app-summary.js'
import type { Anthropic } from '@anthropic-ai/sdk'
import { runTurn, TurnFailed, versionOf, type Pending, type Turn } from './agent/engine.js'
import type { Model, ModelMessage } from './agent/model.js'
import { briefFor, CHANGES_SYSTEM, SYSTEM, TRIAL_SYSTEM } from './agent/prompt.js'
import { isDue, review, REVIEW_MS, type ReviewStage } from './agent/reviewer.js'
import {
  addFollowUps,
  isRequired,
  leaveFollowUpsOpen,
  progress,
  startingTopics,
  TOPIC_LIMIT,
  type State,
} from './agent/state.js'
import { contentBlock, looksRight, seal, unseal } from './attachments.js'
import { latestDocument } from './document-store.js'
import { schema } from './db/client.js'
import { LIMITS, TEXT_TYPES, type answerInput, type FileType, type fileInput } from './inputs.js'
import { agentContext, checkedApp, clientProject, type Deps } from './projects.js'
import { TRIAL_ANSWER_LIMIT, TRIAL_QUESTIONS, TRIAL_TOPICS } from './trial-limits.js'
import { addTrialSpend, monthSpentUsd, trialBudgetOf, trialMonthlyOf, trialOf } from './trial-store.js'

/** The interview as the client drives it: start, answer, leave, come back, finish. */

const {
  interview,
  interviewSession,
  interviewMessage,
  interviewTopic,
  interviewItem,
  exchange,
  attachment,
  ownerQuestion,
} = schema

/** After this long, coming back starts a new session, with a recap. */
export const IDLE_MS = 4 * 60 * 60 * 1000
/** A session's history is started afresh after this many answers. */
export const SESSION_ANSWERS = 40
/** Just longer than the function may run (vercel.json), so a killed turn frees the project. */
export const BUSY_MS = 310 * 1000
export const DEFAULT_BUDGET_USD = 10
const RECENT = 6
/** Model calls must be over this soon into a request, leaving time to store the turn (vercel.json). */
const MODEL_MS = 270 * 1000
/** A reading leaves the interviewer at least this long to ask the next question. */
const AFTER_REVIEW_MS = 60 * 1000
/** With less time than this, a reading isn't worth starting. */
const LEAST_REVIEW_MS = 15 * 1000

const refuse = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message })
export const budgetOf = (deps: Deps) => deps.env.INTERVIEW_BUDGET_USD ?? DEFAULT_BUDGET_USD

type Project = Awaited<ReturnType<typeof clientProject>> & { trial?: boolean }
type Row = typeof interview.$inferSelect
type Session = typeof interviewSession.$inferSelect
type Exchange = typeof exchange.$inferSelect

const systemFor = (project: Project) =>
  project.trial ? TRIAL_SYSTEM : project.kind === 'changes' ? CHANGES_SYSTEM : SYSTEM

/** Whether there is no money left for another call: the project's own, or for a trial, the month's for all trials. */
async function spentUp(deps: Deps, row: Row, trial: boolean) {
  if (!trial) return row.costMicros >= budgetOf(deps) * 1e6
  return row.costMicros >= trialBudgetOf(deps.env) * 1e6 || (await monthSpentUsd(deps.db)) >= trialMonthlyOf(deps.env)
}

export type View = {
  ownerName: string
  clientName: string
  projectName: string
  kind: ProjectKind
  round: number
  trial: boolean
} & (
  | { stage: 'unavailable' | 'paused' | 'budget' }
  /** `app` is what an existing app does today, for the client to read before the first question. */
  | { stage: 'intro'; app?: ShownLine[] }
  | { stage: 'finished'; closing: string }
  | {
      stage: 'question'
      number: number
      recap: string[]
      question: string
      why: string
      choices: string[]
      draft: string
      files: { id: string; name: string }[]
      progress: { done: number; total: number; current: string }
    }
)

export async function interviewRow(deps: Deps, projectId: string): Promise<Row | undefined> {
  const [row] = await deps.db.select().from(interview).where(eq(interview.projectId, projectId))
  return row
}

async function latest(deps: Deps, projectId: string) {
  const [session] = await deps.db
    .select()
    .from(interviewSession)
    .where(eq(interviewSession.projectId, projectId))
    .orderBy(desc(interviewSession.number))
    .limit(1)
  const [asked] = await deps.db
    .select()
    .from(exchange)
    .where(eq(exchange.projectId, projectId))
    .orderBy(desc(exchange.number))
    .limit(1)
  return { session, asked }
}

const fresh = (session: Session) => !session.endedAt && Date.now() - session.lastActivityAt.getTime() < IDLE_MS

/** The question on screen: the newest one, still unanswered, in a session that is still going. */
function onScreen(session: Session | undefined, asked: Exchange | undefined) {
  if (!session || !asked || asked.answer !== null || asked.sessionId !== session.id || !fresh(session)) return null
  return asked
}

export async function loadState(deps: Deps, project: Project): Promise<State> {
  const { topics: ownerTopics } = await agentContext(deps.db, project.id)
  const stored = await deps.db
    .select({ ref: interviewTopic.ref, title: interviewTopic.title, status: interviewTopic.status })
    .from(interviewTopic)
    .where(eq(interviewTopic.projectId, project.id))
    .orderBy(asc(interviewTopic.position))
  // The owner can ask for a topic after it was skipped. Then it's back, and the reason no longer holds.
  const back = new Set<string>()
  const topics = stored.map((t) => {
    const required = isRequired(t.title, ownerTopics)
    if (!required || t.status !== 'skipped') return { ...t, required }
    back.add(t.ref)
    return { ...t, required, status: 'todo' as const }
  })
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
  const items = rows.map((i) => (i.kind === 'skipped' && back.has(i.topicRef ?? '') ? { ...i, closed: true } : i))
  return { clientName: project.clientName, projectName: project.name, topics, items }
}

/**
 * Adds the owner's waiting questions to the records as follow-ups, and returns
 * their refs. Call it under the project's lock, once the topics exist.
 */
export async function takeInQuestions(deps: Deps, project: Project, questions: { id: string }[]): Promise<string[]> {
  if (!questions.length) return []
  const waiting = await deps.db
    .select()
    .from(ownerQuestion)
    .where(
      and(
        eq(ownerQuestion.projectId, project.id),
        eq(ownerQuestion.itemRef, ''),
        inArray(
          ownerQuestion.id,
          questions.map((q) => q.id),
        ),
      ),
    )
    .orderBy(asc(ownerQuestion.createdAt), asc(ownerQuestion.id))
  if (!waiting.length) return []
  const state = await loadState(deps, project)
  const taken = waiting.flatMap((q) => {
    const topicRef = state.topics.find((t) => t.title === q.topic)?.ref ?? ''
    // The owner's questions are taken even when the records are full: dropped, one would never be asked.
    const [item] = addFollowUps(state, [{ topicRef, question: q.text, missing: '' }], Infinity)
    return item ? [{ id: q.id, ref: item.ref }] : []
  })
  await saveState(deps, project.id, state)
  for (const { id, ref } of taken) {
    await deps.db.update(ownerQuestion).set({ itemRef: ref }).where(eq(ownerQuestion.id, id))
  }
  return taken.map((t) => t.ref)
}

export async function saveState(deps: Deps, projectId: string, state: State) {
  if (state.topics.length) {
    await deps.db
      .insert(interviewTopic)
      .values(state.topics.map(({ ref, title, status }, position) => ({ ref, title, status, projectId, position })))
      .onConflictDoUpdate({
        target: [interviewTopic.projectId, interviewTopic.ref],
        set: { status: sql`excluded.status` },
      })
  }
  if (state.items.length) {
    await deps.db
      .insert(interviewItem)
      .values(state.items.map((i, position) => ({ ...i, projectId, position })))
      .onConflictDoUpdate({
        target: [interviewItem.projectId, interviewItem.ref],
        set: { kind: sql`excluded.kind`, closed: sql`excluded.closed` },
      })
  }
  // Fills a name the owner left blank, and never replaces one.
  const { project } = schema
  await deps.db
    .update(project)
    .set({
      clientName: sql`coalesce(nullif(${project.clientName}, ''), ${state.clientName})`,
      name: sql`coalesce(nullif(${project.name}, ''), ${state.projectName})`,
    })
    .where(eq(project.id, projectId))
}

export async function view(deps: Deps, clientId: string, projectId: string): Promise<View> {
  const project = await clientProject(deps.db, clientId, projectId)
  const row = await interviewRow(deps, projectId)
  const trial = Boolean(await trialOf(deps.db, projectId))
  const names = {
    ownerName: project.ownerName,
    clientName: project.clientName,
    projectName: project.name,
    kind: project.kind,
    round: row?.round ?? 1,
    trial,
  }
  if (row?.status === 'finished') return { ...names, stage: 'finished', closing: row.closing }
  if (!deps.model) return { ...names, stage: 'unavailable' }
  const intro = async () => ({
    ...names,
    stage: 'intro' as const,
    ...(project.kind === 'changes' && { app: (await checkedApp(deps.db, projectId)) ?? [] }),
  })
  if (!row) return intro()
  if (await spentUp(deps, row, trial)) return { ...names, stage: 'budget' }
  const { session, asked } = await latest(deps, projectId)
  if (!session) return intro()
  const current = onScreen(session, asked)
  if (!current) return { ...names, stage: 'paused' }
  const state = await loadState(deps, project)
  const files = await deps.db
    .select({ id: attachment.id, name: attachment.name })
    .from(attachment)
    .where(and(eq(attachment.projectId, projectId), eq(attachment.exchangeNumber, current.number)))
    .orderBy(asc(attachment.createdAt))
  const { number, recap, question, why, choices, draft, topicRef } = current
  return {
    ...names,
    stage: 'question',
    number,
    recap,
    question,
    why,
    choices,
    draft,
    files,
    // A trial counts questions, since that is what it has a set number of.
    progress: trial ? { done: number - 1, total: TRIAL_QUESTIONS, current: '' } : progress(state.topics, topicRef),
  }
}

/** Runs `work` alone: a second call for the same project is turned away until this one ends. */
export async function alone<T>(deps: Deps, projectId: string, work: (row: Row) => Promise<T>): Promise<T> {
  await deps.db.insert(interview).values({ projectId }).onConflictDoNothing()
  const [row] = await deps.db
    .update(interview)
    .set({ busyUntil: new Date(Date.now() + BUSY_MS) })
    .where(
      and(eq(interview.projectId, projectId), or(isNull(interview.busyUntil), lt(interview.busyUntil, new Date()))),
    )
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

type Block = Anthropic.Beta.Messages.BetaContentBlockParam
const questionsLeft = (left: number): Block => ({
  type: 'text',
  text: `(From the app, not the client: ${left} ${left === 1 ? 'question' : 'questions'} left in this trial.)`,
})
/** Stands where a file will go; `withFiles` replaces it before anything is sent. */
interface FileRef {
  type: 'file_ref'
  id: string
}
const isRef = (block: Block | FileRef): block is FileRef => block.type === 'file_ref'
const fileRef = (id: string) => ({ type: 'file_ref', id }) as unknown as Block
const blocks = (message: ModelMessage) =>
  Array.isArray(message.content) ? (message.content as (Block | FileRef)[]) : []

/** Swaps stored file references for the files themselves. The same every time, so the cache holds. */
async function withFiles(deps: Deps, projectId: string, messages: ModelMessage[]): Promise<ModelMessage[]> {
  const refs = messages.flatMap((m) => blocks(m).filter(isRef))
  if (!refs.length) return messages
  const found = await deps.db
    .select()
    .from(attachment)
    .where(
      and(
        eq(attachment.projectId, projectId),
        inArray(
          attachment.id,
          refs.map((r) => r.id),
        ),
      ),
    )
  const byId = new Map(found.map((f) => [f.id, f]))
  return messages.map((m) => {
    if (!Array.isArray(m.content)) return m
    const content = blocks(m).map((b) => {
      if (!isRef(b)) return b
      const file = byId.get(b.id)!
      return contentBlock(file.name, file.type as FileType, unseal(deps.env.BETTER_AUTH_SECRET, file.sealed))
    })
    return { ...m, content } as ModelMessage
  })
}

const answerText = (input: z.infer<typeof answerInput>) =>
  input.skipped ? 'Skipped: not sure, come back to this.' : [input.choice, input.text].filter(Boolean).join('\n\n')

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

/** One reading by the reviewer, if one is due. It never stops the interview: on failure, `ok` is false. */
async function readBack(
  deps: Deps & { model: Model },
  project: Project,
  stage: ReviewStage,
  state: State,
  until: number,
  current?: { question: string; answer: string },
) {
  const timeMs = Math.min(REVIEW_MS, until - Date.now() - AFTER_REVIEW_MS)
  if (timeMs < LEAST_REVIEW_MS) return null
  const row = (await interviewRow(deps, project.id))!
  if (row.costMicros >= budgetOf(deps) * 1e6) return null
  const transcript = await transcriptFor(deps, project.id, current)
  if (!isDue(stage, row.reviewPasses, transcript.length - row.reviewedAnswers)) return null
  const { about, notes, app } = await agentContext(deps.db, project.id)
  const sent = await deps.db
    .select({ name: attachment.name })
    .from(attachment)
    .where(eq(attachment.projectId, project.id))
    .orderBy(asc(attachment.createdAt))
  const files = sent.map((f) => f.name)
  const result = await review(deps.model, { stage, about, notes, app, state, transcript, files, timeMs })
  return { ...result, counted: { reviewPasses: row.reviewPasses + 1, reviewedAnswers: transcript.length } }
}

const countReview = (deps: Deps, projectId: string, counted: { reviewPasses: number; reviewedAnswers: number }) =>
  deps.db.update(interview).set(counted).where(eq(interview.projectId, projectId))

/**
 * Takes one turn and stores it. Without `reply` this opens a new session; with
 * it, the client's answer goes into the session that asked the question.
 */
async function takeTurn(
  deps: Deps & { model: Model },
  project: Project,
  reply?: { session: Session; history: ModelMessage[]; pending: Pending; answer: string; files: { id: string }[] },
  carried?: { question: string; answer: string; files: { id: string }[] },
) {
  const until = Date.now() + MODEL_MS
  const context = await agentContext(deps.db, project.id)
  // Only a new session is briefed, and a new question of the owner's always opens one.
  const queued = reply ? [] : await takeInQuestions(deps, project, context.questions ?? [])
  const state = await loadState(deps, project)
  const { session: previous, asked } = await latest(deps, project.id)
  const number = previous ? previous.number + (reply ? 0 : 1) : 1
  const files = (reply ?? carried)?.files ?? []
  const answered = reply?.answer ?? carried?.answer
  const current = asked && answered !== undefined ? { question: asked.question, answer: answered } : undefined

  let history: ModelMessage[] = []
  let message: ModelMessage
  // One reading in a request at most, so two can't use up its time.
  let read = false
  if (reply) {
    history = reply.history
    message = {
      role: 'user',
      content: [
        ...reply.pending.results,
        { type: 'tool_result', tool_use_id: reply.pending.askId, content: reply.answer },
        ...files.map((f) => fileRef(f.id)),
        ...(project.trial ? [questionsLeft(TRIAL_QUESTIONS - (asked?.number ?? 0))] : []),
      ],
    }
  } else {
    // A new session is when the reviewer reads what the last one covered, so its follow-ups are in the brief.
    // A trial is too short for a second reader.
    const found = project.trial ? null : await readBack(deps, project, 'between', state, until, current)
    if (found) {
      read = true
      await spend(deps, project.id, found.costUsd)
      if (found.ok) {
        addFollowUps(state, found.followUps)
        await saveState(deps, project.id, state)
        await countReview(deps, project.id, found.counted)
      }
    }
    const recent = await deps.db
      .select({ question: exchange.question, answer: exchange.answer })
      .from(exchange)
      .where(and(eq(exchange.projectId, project.id), sql`${exchange.answer} is not null`))
      .orderBy(desc(exchange.number))
      .limit(RECENT)
    // The first session after the owner reopened it starts from the document the client checked.
    const { reopenedAt } = (await interviewRow(deps, project.id))!
    const again = reopenedAt && (!previous || previous.startedAt < reopenedAt)
    const brief = briefFor({
      previous: again ? await latestDocument(deps.db, project.id) : undefined,
      session: number,
      ownerName: project.ownerName,
      about: context.about,
      notes: context.notes,
      app: context.app,
      state,
      recent: recent.reverse().map((e) => ({ question: e.question, answer: e.answer! })),
      justAnswered: carried && { question: carried.question, answer: carried.answer },
      askNext: queued,
      questionsLeft: project.trial ? TRIAL_QUESTIONS - (asked?.number ?? 0) : undefined,
    })
    message = { role: 'user', content: [{ type: 'text', text: brief }, ...files.map((f) => fileRef(f.id))] }
  }

  let turn: Turn
  // Counted only once the turn is stored, so the follow-ups it queued aren't lost with a failed one.
  let counted: { reviewPasses: number; reviewedAnswers: number } | undefined
  try {
    const sent = await withFiles(deps, project.id, [...history, message])
    turn = await runTurn(deps.model, {
      history: sent.slice(0, -1),
      message: sent.at(-1)!,
      state,
      until,
      system: systemFor(project),
      review: async (latestState) => {
        if (read || project.trial) return null
        const found = await readBack(deps, project, 'ending', latestState, until, current)
        if (found?.ok) counted = found.counted
        return found
      },
    })
  } catch (error) {
    if (!(error instanceof TurnFailed)) throw error
    console.error('[interview]', error.message)
    await spend(deps, project.id, error.costUsd)
    throw error.reason === 'refused'
      ? refuse('The interviewer couldn’t respond to that. Try putting it another way.')
      : new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: files.length
            ? 'Try again. If it keeps happening, take the file off.'
            : 'Check your connection and try again.',
        })
  }
  await spend(deps, project.id, turn.costUsd)

  const nextNumber = asked ? asked.number + 1 : 1
  const pending = turn.pending && { ...turn.pending, number: nextNumber }
  let sessionId = reply?.session.id
  if (!sessionId) {
    const [created] = await deps.db
      .insert(interviewSession)
      .values({ projectId: project.id, number, version: versionOf(deps.model, context, systemFor(project)) })
      .returning({ id: interviewSession.id })
    sessionId = created!.id
  }
  // The history holds the references, not the files. One statement, so it is all there or none of it.
  const added = [message, ...turn.added.slice(1)]
  await deps.db
    .insert(interviewMessage)
    .values(added.map((payload, i) => ({ sessionId, seq: history.length + i, payload })))
  await deps.db
    .update(interviewSession)
    .set({
      pending,
      lastActivityAt: new Date(),
      answers: sql`${interviewSession.answers} + ${reply ? 1 : 0}`,
    })
    .where(eq(interviewSession.id, sessionId))
  await saveState(deps, project.id, turn.state)
  if (counted) await countReview(deps, project.id, counted)
  if (asked && answered !== undefined) {
    await deps.db
      .update(exchange)
      .set({ answer: answered, draft: '', answeredAt: new Date() })
      .where(and(eq(exchange.projectId, project.id), eq(exchange.number, asked.number)))
  }
  if (turn.ask) {
    const { topicRef, recap, question, why, choices } = turn.ask
    await deps.db.insert(exchange).values({
      projectId: project.id,
      number: nextNumber,
      sessionId,
      topicRef,
      recap,
      question,
      why,
      choices,
    })
  } else {
    await finishAfterTurn(deps, project, turn.closing!, turn.stopped)
  }
}

/**
 * Ends the interview, unless the owner added a question while this turn ran.
 * Then it stays open, and the client's next visit opens a session that asks it.
 * A client who asked to stop is done either way.
 */
async function finishAfterTurn(deps: Deps, project: Project, closing: string, stopped: boolean) {
  const unseen = deps.db
    .select({ id: ownerQuestion.id })
    .from(ownerQuestion)
    .where(and(eq(ownerQuestion.projectId, project.id), eq(ownerQuestion.itemRef, '')))
  // One statement, so a question can't slip in between the check and the change.
  await deps.db
    .update(interview)
    .set({ status: 'finished', closing })
    .where(and(eq(interview.projectId, project.id), stopped ? undefined : notExists(unseen)))
  if (stopped) await leaveQuestionsOpen(deps, project)
}

/** Questions the owner was still waiting on stay on record as open ones. */
async function leaveQuestionsOpen(deps: Deps, project: Project) {
  const { questions } = await agentContext(deps.db, project.id)
  await takeInQuestions(deps, project, questions ?? [])
  const state = await loadState(deps, project)
  leaveFollowUpsOpen(state)
  await saveState(deps, project.id, state)
}

/** The first time, the whole list. Later, any topic the owner has added since. */
async function addOwnersTopics(deps: Deps, projectId: string, trial: boolean, kind: ProjectKind) {
  const { topics } = await agentContext(deps.db, projectId)
  const existing = await deps.db
    .select({ title: interviewTopic.title })
    .from(interviewTopic)
    .where(eq(interviewTopic.projectId, projectId))
  const have = new Set(existing.map((t) => t.title))
  const added = existing.length
    ? topics
        .filter((title) => !have.has(title))
        .slice(0, TOPIC_LIMIT - existing.length)
        .map((title, i) => ({ ref: `t${existing.length + i + 1}`, title, status: 'todo' as const }))
    : trial
      ? TRIAL_TOPICS.map((title, i) => ({ ref: `t${i + 1}`, title, status: 'todo' as const }))
      : startingTopics(topics, kind)
  if (!added.length) return
  await deps.db
    .insert(interviewTopic)
    .values(
      added.map(({ ref, title, status }, i) => ({ ref, title, status, projectId, position: existing.length + i })),
    )
    .onConflictDoNothing()
}

/** Checks everything an interviewer turn needs, and hands `work` the lock. */
async function turnFor(
  deps: Deps,
  clientId: string,
  projectId: string,
  work: (deps: Deps & { model: Model }, project: Project) => Promise<void>,
) {
  const project = await clientProject(deps.db, clientId, projectId)
  const { model } = deps
  if (!model) throw refuse('The interview isn’t ready yet.')
  await alone(deps, projectId, async (row) => {
    const trial = Boolean(await trialOf(deps.db, projectId))
    if (row.status === 'finished' || (await spentUp(deps, row, trial))) return
    await addOwnersTopics(deps, projectId, trial, project.kind)
    await work({ ...deps, model }, { ...project, trial })
  })
  return view(deps, clientId, projectId)
}

async function hasFiles(deps: Deps, projectId: string, question: number) {
  const [found] = await deps.db
    .select({ id: attachment.id })
    .from(attachment)
    .where(and(eq(attachment.projectId, projectId), eq(attachment.exchangeNumber, question)))
    .limit(1)
  return Boolean(found)
}

/** Opens the first session, or a new one for someone coming back. */
export function start(deps: Deps, clientId: string, projectId: string) {
  return turnFor(deps, clientId, projectId, async (deps, project) => {
    const { session, asked } = await latest(deps, projectId)
    // Already at a question, under the same instructions: nothing to do.
    const context = await agentContext(deps.db, projectId)
    if (onScreen(session, asked) && session!.version === versionOf(deps.model, context, systemFor(project))) return
    // Something typed or attached belongs to the question it was for, so that one comes back as it was.
    // Not across rounds: a question left from before the owner reopened it has had its day.
    const { reopenedAt } = (await interviewRow(deps, projectId))!
    const old = reopenedAt && session && session.startedAt < reopenedAt
    const open = session && !old && asked?.sessionId === session.id && asked.answer === null
    // In a trial it always does, so leaving and coming back doesn't use up a question.
    if (open && (project.trial || asked.draft || (await hasFiles(deps, projectId, asked.number)))) {
      await deps.db
        .update(interviewSession)
        .set({ endedAt: null, lastActivityAt: new Date() })
        .where(eq(interviewSession.id, session.id))
      return
    }
    await takeTurn(deps, project)
  })
}

export function answer(deps: Deps, clientId: string, projectId: string, input: z.infer<typeof answerInput>) {
  return turnFor(deps, clientId, projectId, async (deps, project) => {
    const { session, asked } = await latest(deps, projectId)
    // A second press, or a tab left behind: show where things are instead.
    if (!session || !asked || asked.number !== input.question || asked.answer !== null) return
    const text = answerText(input)
    if (project.trial && text.length > TRIAL_ANSWER_LIMIT) {
      throw refuse(`Keep it under ${TRIAL_ANSWER_LIMIT} characters.`)
    }
    // The last question of a trial needs no next one, so its answer is kept without a call.
    if (project.trial && asked.number >= TRIAL_QUESTIONS) return finishTrial(deps, project, asked.number, text)
    await deps.db
      .update(exchange)
      .set({ draft: [input.choice, input.text].filter(Boolean).join('\n\n') })
      .where(and(eq(exchange.projectId, projectId), eq(exchange.number, asked.number)))
    const files = await deps.db
      .select({ id: attachment.id })
      .from(attachment)
      .where(and(eq(attachment.projectId, projectId), eq(attachment.exchangeNumber, asked.number)))
      .orderBy(asc(attachment.createdAt))

    const rows = await deps.db
      .select({ payload: interviewMessage.payload })
      .from(interviewMessage)
      .where(eq(interviewMessage.sessionId, session.id))
      .orderBy(asc(interviewMessage.seq))
    const history = rows.map((r) => r.payload as ModelMessage)
    const pending = session.pending as (Pending & { number: number }) | null

    const context = await agentContext(deps.db, projectId)
    // Carry on in the same session only if its history can take this answer.
    const carryOn =
      asked.sessionId === session.id &&
      fresh(session) &&
      session.version === versionOf(deps.model, context, systemFor(project)) &&
      session.answers < SESSION_ANSWERS &&
      pending?.number === asked.number &&
      endsAsking(history, pending.askId)

    if (carryOn) {
      const { askId, results } = pending!
      await takeTurn(deps, project, { session, history, pending: { askId, results }, answer: text, files })
    } else {
      await takeTurn(deps, project, undefined, { question: asked.question, answer: text, files })
    }
  })
}

function endsAsking(history: ModelMessage[], askId: string) {
  const last = history.at(-1)
  if (last?.role !== 'assistant' || !Array.isArray(last.content)) return false
  return last.content.some((b) => b.type === 'tool_use' && b.id === askId)
}

async function finishTrial(deps: Deps, project: Project, number: number, answer: string) {
  await deps.db
    .update(exchange)
    .set({ answer, draft: '', answeredAt: new Date() })
    .where(and(eq(exchange.projectId, project.id), eq(exchange.number, number)))
  const state = await loadState(deps, project)
  for (const t of state.topics) if (t.status === 'todo' || t.status === 'active') t.status = 'open'
  await saveState(deps, project.id, state)
  await deps.db
    .update(interview)
    .set({ status: 'finished', closing: 'Thanks. That’s all the questions.' })
    .where(eq(interview.projectId, project.id))
}

/** Save and exit: what's typed is kept, and the next visit opens with a recap. */
export async function pause(deps: Deps, clientId: string, projectId: string, question: number, draft: string) {
  await clientProject(deps.db, clientId, projectId)
  await deps.db
    .update(exchange)
    .set({ draft })
    .where(and(eq(exchange.projectId, projectId), eq(exchange.number, question), isNull(exchange.answer)))
  await deps.db
    .update(interviewSession)
    .set({ endedAt: new Date() })
    .where(and(eq(interviewSession.projectId, projectId), isNull(interviewSession.endedAt)))
  return view(deps, clientId, projectId)
}

/** The client says they're done. What wasn't covered stays open. No model call, so it always works. */
export async function finish(deps: Deps, clientId: string, projectId: string) {
  const project = await clientProject(deps.db, clientId, projectId)
  await alone(deps, projectId, async () => {
    await leaveQuestionsOpen(deps, project)
    const state = await loadState(deps, project)
    for (const t of state.topics) if (t.status === 'todo' || t.status === 'active') t.status = 'open'
    leaveFollowUpsOpen(state)
    await saveState(deps, projectId, state)
    await deps.db
      .update(interview)
      .set({ status: 'finished', closing: 'Thank you. What we didn’t get to is noted as still open.' })
      .where(and(eq(interview.projectId, projectId), eq(interview.status, 'open')))
  })
  return view(deps, clientId, projectId)
}

/** The unanswered question a file is being added to or taken from. */
async function openQuestion(deps: Deps, projectId: string, number: number) {
  const { session, asked } = await latest(deps, projectId)
  if (!session || asked?.number !== number || asked.answer !== null) throw refuse('That question has moved on.')
}

export async function attach(
  deps: Deps,
  clientId: string,
  projectId: string,
  question: number,
  file: z.infer<typeof fileInput>,
) {
  await clientProject(deps.db, clientId, projectId)
  if (await trialOf(deps.db, projectId)) throw refuse('Files can’t be attached in a trial.')
  const data = Buffer.from(file.data, 'base64')
  if (!data.length) throw refuse('That file is empty.')
  if (data.length > LIMITS.fileBytes) throw refuse('That file is over 3 MB.')
  if (!looksRight(file.type, data)) throw refuse('That file doesn’t look like what its name says.')
  if (TEXT_TYPES.includes(file.type) && data.length > LIMITS.textFileBytes) {
    throw refuse('That text file is over 200 KB.')
  }
  await alone(deps, projectId, async () => {
    await openQuestion(deps, projectId, question)
    const [{ total, bytes }] = (await deps.db
      .select({ total: count(), bytes: sum(attachment.size).mapWith(Number) })
      .from(attachment)
      .where(eq(attachment.projectId, projectId))) as [{ total: number; bytes: number | null }]
    if (total >= LIMITS.files) throw refuse(`A project holds up to ${LIMITS.files} files.`)
    if ((bytes ?? 0) + data.length > LIMITS.allFileBytes) throw refuse('There’s no room for more files here.')
    await deps.db.insert(attachment).values({
      projectId,
      exchangeNumber: question,
      name: file.name,
      type: file.type,
      size: data.length,
      sealed: seal(deps.env.BETTER_AUTH_SECRET, data),
    })
  })
  return view(deps, clientId, projectId)
}

/** Only before the answer it belongs to is sent: after that it is part of the history. */
export async function removeFile(deps: Deps, clientId: string, projectId: string, question: number, fileId: string) {
  await clientProject(deps.db, clientId, projectId)
  await alone(deps, projectId, async () => {
    await openQuestion(deps, projectId, question)
    await deps.db
      .delete(attachment)
      .where(
        and(eq(attachment.id, fileId), eq(attachment.projectId, projectId), eq(attachment.exchangeNumber, question)),
      )
  })
  return view(deps, clientId, projectId)
}
