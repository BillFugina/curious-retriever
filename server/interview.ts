import { randomUUID } from 'node:crypto'
import { TRPCError } from '@trpc/server'
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  not,
  notExists,
  or,
  sql,
  sum,
  type WithSubquery,
} from 'drizzle-orm'
import type { z } from 'zod'
import type { ProjectKind, ShownLine } from './app-summary.js'
import type { Anthropic } from '@anthropic-ai/sdk'
import { runTurn, TurnFailed, versionOf, type Pending, type Turn } from './agent/engine.js'
import type { Model, ModelMessage } from './agent/model.js'
import { briefFor, CHANGES_SYSTEM, SET_ASIDE, SYSTEM, TRIAL_SYSTEM, wentBack } from './agent/prompt.js'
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
import {
  answerText,
  LIMITS,
  TEXT_TYPES,
  type answerInput,
  type FileType,
  type fileInput,
  type typedInput,
} from './inputs.js'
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

/** Stands as the answer to a question set aside that the client still couldn't answer. */
export const LEFT_OPEN = 'Not sure. Left open.'
const TRIAL_CLOSING = 'Thanks. That’s all the questions.'
const CLOSING = 'Thank you. What we didn’t get to is noted as still open.'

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

/** A question as the client sees it, with what they have typed, picked and attached but not sent. */
export type Asked = {
  number: number
  question: string
  why: string
  choices: string[]
  draft: string
  choice: string
  files: { id: string; name: string }[]
  /** They answered it after setting it aside, but what they sent couldn't be read. */
  returned: boolean
}

export type View = {
  /** When it was read, so a page can tell the newer of two. */
  at: number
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
  | (Asked & {
      stage: 'question'
      recap: string[]
      progress: { done: number; total: number; current: string }
      /**
       * Not empty when there is nothing more to ask, so this is one they set
       * aside: because the interviewer is done, or because the client is.
       */
      back: Row['ending']
      /** The others they set aside, in the order they were asked. */
      setAside: Asked[]
      /** Their last few answers, so a page that lost the reply can tell whether its own arrived. */
      latest: { number: number; answer: string }[]
    })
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

/** Whether the newest question is still to be answered. One set aside has made way for the next. */
const isOpen = (asked: Exchange) => asked.answer === null && !asked.setAsideAt

/** The question on screen: the newest one, still open, in a session that is still going. */
function onScreen(session: Session | undefined, asked: Exchange | undefined) {
  if (!session || !asked || !isOpen(asked) || asked.sessionId !== session.id || !fresh(session)) return null
  return asked
}

const theQuestion = (projectId: string, number: number) =>
  and(eq(exchange.projectId, projectId), eq(exchange.number, number))
const theQuestions = (projectId: string, some: { number: number }[]) =>
  and(
    eq(exchange.projectId, projectId),
    inArray(
      exchange.number,
      some.map((e) => e.number),
    ),
  )

/** The questions the client set aside that are still waiting, in the order they were asked. */
const waitingAside = (deps: Deps, projectId: string) =>
  deps.db
    .select()
    .from(exchange)
    .where(and(eq(exchange.projectId, projectId), isNotNull(exchange.setAsideAt), isNull(exchange.answer)))
    .orderBy(asc(exchange.number))

const filesFor = async (deps: Deps, projectId: string, some: { number: number }[]) =>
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

/** The topics and records, to be stored along with something else in one statement. */
function stateWrites(deps: Deps, projectId: string, { topics, items }: State) {
  const writes = []
  if (topics.length) {
    const rows = topics.map(({ ref, title, status }, position) => ({ ref, title, status, projectId, position }))
    writes.push(
      deps.db.$with('topics').as(
        deps.db
          .insert(interviewTopic)
          .values(rows)
          .onConflictDoUpdate({
            target: [interviewTopic.projectId, interviewTopic.ref],
            set: { status: sql`excluded.status` },
          })
          .returning({ ref: interviewTopic.ref }),
      ),
    )
  }
  if (items.length) {
    writes.push(
      deps.db.$with('items').as(
        deps.db
          .insert(interviewItem)
          .values(items.map((i, position) => ({ ...i, projectId, position })))
          .onConflictDoUpdate({
            target: [interviewItem.projectId, interviewItem.ref],
            set: { kind: sql`excluded.kind`, closed: sql`excluded.closed` },
          })
          .returning({ ref: interviewItem.ref }),
      ),
    )
  }
  return writes
}

export async function saveState(deps: Deps, projectId: string, state: State) {
  // Fills a name the owner left blank, and never replaces one.
  const { project } = schema
  await deps.db
    .with(...stateWrites(deps, projectId, state))
    .update(project)
    .set({
      clientName: sql`coalesce(nullif(${project.clientName}, ''), ${state.clientName})`,
      name: sql`coalesce(nullif(${project.name}, ''), ${state.projectName})`,
    })
    .where(eq(project.id, projectId))
}

export async function view(deps: Deps, clientId: string, projectId: string): Promise<View> {
  const at = Date.now()
  const project = await clientProject(deps.db, clientId, projectId)
  const row = await interviewRow(deps, projectId)
  const trial = Boolean(await trialOf(deps.db, projectId))
  const names = {
    at,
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
  const waiting = await waitingAside(deps, projectId)
  const spent = await spentUp(deps, row, trial)
  const back = onlyAsideLeft(row, trial, spent, waiting)
  // Once the interviewer is done, no money is needed to end it.
  if (spent && !back && !row.ending) return { ...names, stage: 'budget' }
  const { session, asked } = await latest(deps, projectId)
  if (!session) return intro()
  // One that is ending with nothing waiting was cut short, and coming back ends it.
  const current = back ? fresh(session) && waiting.shift() : !row.ending && onScreen(session, asked)
  if (!current) return { ...names, stage: 'paused' }
  const state = await loadState(deps, project)
  const files = await filesFor(deps, projectId, [current, ...waiting])
  const recent = await deps.db
    .select({ number: exchange.number, answer: exchange.answer })
    .from(exchange)
    .where(and(eq(exchange.projectId, projectId), isNotNull(exchange.answer)))
    .orderBy(sql`${exchange.answeredAt} desc nulls last`, desc(exchange.number))
    .limit(3)
  const shown = ({ number, question, why, choices, draft, choice, late }: Exchange): Asked => ({
    number,
    question,
    why,
    choices,
    draft: draft && '',
    choice,
    files: files.filter((f) => f.number === number).map(({ id, name }) => ({ id, name })),
    returned: late === 'returned',
  })
  return {
    ...names,
    ...shown(current),
    stage: 'question',
    recap: current.recap,
    // A trial counts questions, since that is what it has a set number of.
    progress: trial
      ? { done: current.number - 1, total: TRIAL_QUESTIONS, current: '' }
      : progress(state.topics, current.topicRef),
    back,
    setAside: waiting.map(shown),
    latest: recent.map((e) => ({ number: e.number, answer: e.answer! })),
  }
}

/**
 * Why there is nothing left but the questions set aside, or empty when there is
 * more to ask or nothing waiting. Going through them calls no model, so a trial
 * whose money has run out still can.
 */
function onlyAsideLeft(row: Row, trial: boolean, spent: boolean, waiting: unknown[]): Row['ending'] {
  if (!waiting.length) return ''
  return row.ending || (trial && spent ? 'stopped' : '')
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
      try {
        return contentBlock(file.name, file.type as FileType, unseal(deps.env.BETTER_AUTH_SECRET, file.sealed))
      } catch {
        // Sealed with an earlier secret. Turned away like one the model can't open.
        throw new TurnFailed('unreadable', 0, 'a file can’t be unsealed', file.id)
      }
    })
    return { ...m, content } as ModelMessage
  })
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

/** One reading by the reviewer, if one is due. It never stops the interview: on failure, `ok` is false. */
async function readBack(
  deps: Deps & { model: Model },
  project: Project,
  stage: ReviewStage,
  state: State,
  until: number,
  setAside: string[],
  current?: { number: number; question: string; answer: string },
) {
  const timeMs = Math.min(REVIEW_MS, until - Date.now() - AFTER_REVIEW_MS)
  if (timeMs < LEAST_REVIEW_MS) return null
  const row = (await interviewRow(deps, project.id))!
  if (row.costMicros >= budgetOf(deps) * 1e6) return null
  const transcript = await transcriptFor(
    deps,
    project.id,
    current && { question: current.question, answer: current.answer },
  )
  if (!isDue(stage, row.reviewPasses, transcript.length - row.reviewedAnswers)) return null
  const { about, notes, app } = await agentContext(deps.db, project.id)
  const files = await sentFiles(deps, project.id, current?.number)
  // Read before the interviewer has taken it, the answer on its way may yet be replaced by another.
  const read = transcript.length - (stage === 'between' && current ? 1 : 0)
  const result = await review(deps.model, { stage, about, notes, app, state, transcript, files, setAside, timeMs })
  return { ...result, counted: { reviewPasses: row.reviewPasses + 1, reviewedAnswers: read } }
}

const countReview = (deps: Deps, projectId: string, counted: { reviewPasses: number; reviewedAnswers: number }) =>
  deps.db.update(interview).set(counted).where(eq(interview.projectId, projectId))

/** What the client did with the question on screen. No answer means they set it aside, and nothing of it is sent. */
type Said = { answer: string; files: { id: string }[] } | { answer: null; draft: string; choice: string }

/**
 * Takes one turn and stores it. With `reply` it goes on in the session that
 * asked the question; without, it opens a new one. Either way it hands over the
 * answers to questions set aside that the interviewer hasn't read yet.
 */
async function takeTurn(
  deps: Deps & { model: Model },
  project: Project,
  said?: Said,
  reply?: { session: Session; history: ModelMessage[]; pending: Pending },
) {
  const until = Date.now() + MODEL_MS
  const row = (await interviewRow(deps, project.id))!
  const context = await agentContext(deps.db, project.id)
  // Only a new session is briefed, and a new question of the owner's always opens one.
  const queued = reply ? [] : await takeInQuestions(deps, project, context.questions ?? [])
  const state = await loadState(deps, project)
  const { session: previous, asked } = await latest(deps, project.id)
  const number = previous ? previous.number + (reply ? 0 : 1) : 1
  const files = said?.answer != null ? said.files : []
  const current =
    asked && said?.answer != null ? { number: asked.number, question: asked.question, answer: said.answer } : undefined

  const late = await deps.db
    .select()
    .from(exchange)
    .where(and(eq(exchange.projectId, project.id), eq(exchange.late, 'unread'), isNotNull(exchange.answer)))
    .orderBy(asc(exchange.number))
  const lateFiles = await filesFor(deps, project.id, late)
  const cameBackTo = late.map((e) => ({
    question: e.question,
    answer: e.answer!,
    files: lateFiles.filter((f) => f.number === e.number).map((f) => f.name),
  }))
  // Those still waiting, with the one just set aside last.
  const aside = await waitingAside(deps, project.id)
  if (asked && said?.answer === null) aside.push(asked)
  const setAside = aside.map((e) => e.question)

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
        { type: 'tool_result', tool_use_id: reply.pending.askId, content: said?.answer ?? SET_ASIDE },
        ...files.map((f) => fileRef(f.id)),
        ...(late.length ? [{ type: 'text' as const, text: wentBack(cameBackTo) }] : []),
        ...lateFiles.map((f) => fileRef(f.id)),
        ...(project.trial ? [questionsLeft(TRIAL_QUESTIONS - (asked?.number ?? 0))] : []),
      ],
    }
  } else {
    // A new session is when the reviewer reads what the last one covered, so its follow-ups are in the brief.
    // A trial is too short for a second reader.
    // Nor is it only between when this is to be the last one: it is read as it ends.
    const found =
      project.trial || row.ending ? null : await readBack(deps, project, 'between', state, until, setAside, current)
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
    const { reopenedAt } = row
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
      justAnswered: current && { question: current.question, answer: current.answer },
      setAside: aside,
      justSetAside: said?.answer === null,
      cameBackTo,
      wrappingUp: row.ending !== '',
      askNext: queued,
      questionsLeft: project.trial ? TRIAL_QUESTIONS - (asked?.number ?? 0) : undefined,
    })
    message = {
      role: 'user',
      content: [{ type: 'text', text: brief }, ...[...files, ...lateFiles].map((f) => fileRef(f.id))],
    }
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
        // With questions still set aside it isn't the end: another turn follows once they are answered.
        if (read || project.trial || aside.length) return null
        const found = await readBack(deps, project, 'ending', latestState, until, setAside, current)
        if (found?.ok) counted = found.counted
        return found
      },
    })
  } catch (error) {
    if (!(error instanceof TurnFailed)) throw error
    console.error('[interview]', error.message)
    await spend(deps, project.id, error.costUsd)
    // It may be one of the late answers that can't be taken in, and it would go along with every turn from now on.
    // Only a file can be unreadable, and one with this answer comes first. One left open has nothing of theirs.
    const suspect = (e: Exchange) =>
      error.reason === 'unreadable'
        ? lateFiles.some((f) => f.number === e.number && (error.fileId ? f.id === error.fileId : !files.length))
        : Boolean(e.draft || e.choice)
    const theirs = late.filter(suspect)
    if (error.reason !== 'broken' && theirs.length) {
      await giveBack(deps, project.id, theirs)
      throw refuse(
        'We couldn’t read something you sent for a question you’d set aside, so it’s set aside again. Try this once more.',
      )
    }
    throw error.reason === 'refused'
      ? new TRPCError({
          code: 'BAD_REQUEST',
          message: 'The interviewer couldn’t respond to that. Try putting it another way.',
          cause: error,
        })
      : new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: files.length
            ? 'Try again. If it keeps happening, take the file off.'
            : 'Check your connection and try again.',
          cause: error,
        })
  }
  await spend(deps, project.id, turn.costUsd)

  const nextNumber = asked ? asked.number + 1 : 1
  const pending = turn.pending && { ...turn.pending, number: nextNumber }
  const sessionId = reply?.session.id ?? randomUUID()
  const now = { pending, lastActivityAt: new Date() }
  const version = versionOf(deps.model, context, systemFor(project))
  const opened = deps.db.$with('opened').as(
    reply
      ? deps.db
          .update(interviewSession)
          .set({ ...now, answers: sql`${interviewSession.answers} + 1` })
          .where(eq(interviewSession.id, sessionId))
          .returning({ id: interviewSession.id })
      : deps.db
          .insert(interviewSession)
          .values({ ...now, id: sessionId, projectId: project.id, number, version })
          .returning({ id: interviewSession.id }),
  )
  // The history holds the references, not the files.
  const added = [message, ...turn.added.slice(1)]
  const heard = deps.db.$with('heard').as(
    deps.db
      .insert(interviewMessage)
      .values(added.map((payload, i) => ({ sessionId, seq: history.length + i, payload })))
      .returning({ seq: interviewMessage.seq }),
  )
  // One statement, so the interviewer has heard of the question on screen, and kept what it made of the answer,
  // exactly when it is settled. Cut off before this, it is still on screen with what they typed. After it, the next
  // visit goes on from there.
  const writes: WithSubquery[] = [opened, heard, ...stateWrites(deps, project.id, turn.state)]
  if (late.length) {
    writes.push(
      deps.db
        .$with('taken_in')
        .as(
          deps.db
            .update(exchange)
            .set({ late: '', draft: '', choice: '' })
            .where(theQuestions(project.id, late))
            .returning({ number: exchange.number }),
        ),
    )
  }
  if (turn.closing !== null) {
    const ending = turn.stopped ? 'stopped' : 'covered'
    writes.push(
      deps.db
        .$with('closing')
        .as(
          deps.db
            .update(interview)
            .set({ ending, closing: turn.closing })
            .where(eq(interview.projectId, project.id))
            .returning({ projectId: interview.projectId }),
        ),
    )
  }
  const stored = deps.db.with(...writes)
  if (asked && said) {
    // As it stood when they pressed it, whatever another tab has saved since.
    const kept = said.answer === null ? { draft: said.draft, choice: said.choice } : {}
    await stored
      .update(exchange)
      .set({ ...settled(said.answer), ...kept })
      .where(theQuestion(project.id, asked.number))
  } else {
    await stored.select({ id: opened.id }).from(opened)
  }
  // The names it may have filled in.
  await saveState(deps, project.id, { ...turn.state, topics: [], items: [] })
  if (counted) await countReview(deps, project.id, counted)
  if (turn.ask) {
    // Before the question, so one that is set aside later isn't taken for the end.
    if (row.ending) {
      await deps.db.update(interview).set({ ending: '', closing: '' }).where(eq(interview.projectId, project.id))
    }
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
    await finishAfterTurn(deps, project, turn.stopped)
  }
}

/** What becomes of the question on screen. Set aside, it keeps what was typed, picked and attached. */
const settled = (answer: string | null) =>
  answer === null ? { setAsideAt: new Date() } : { answer, draft: '', choice: '', answeredAt: new Date() }

/** Puts late answers back among the questions set aside, as they were. */
async function giveBack(deps: Deps, projectId: string, late: Exchange[]) {
  // The reviewer may have read them already. What replaces them is new to it.
  const recount = deps.db.$with('recount').as(
    deps.db
      .update(interview)
      .set({ reviewedAnswers: sql`greatest(${interview.reviewedAnswers} - ${late.length}::int, 0)` })
      .where(eq(interview.projectId, projectId))
      .returning({ projectId: interview.projectId }),
  )
  await deps.db
    .with(recount)
    .update(exchange)
    .set({ answer: null, answeredAt: null, setAsideAt: new Date(), late: 'returned' })
    .where(theQuestions(projectId, late))
}

/**
 * Ends the interview, unless questions the client set aside are waiting: those
 * come back first. Nor does it end if the owner added a question while this
 * turn ran. Then it stays open, and the client's next visit opens a session
 * that asks it. A client who asked to stop is done with new questions either way.
 */
async function finishAfterTurn(deps: Deps, project: Project, stopped: boolean) {
  // Setting aside takes the project's lock, which this turn holds, so none can turn up in between.
  if ((await waitingAside(deps, project.id)).length) return
  const unseen = deps.db
    .select({ id: ownerQuestion.id })
    .from(ownerQuestion)
    .where(and(eq(ownerQuestion.projectId, project.id), eq(ownerQuestion.itemRef, '')))
  // One statement, so a question can't slip in between the check and the change.
  await deps.db
    .update(interview)
    .set({ status: 'finished', ending: '' })
    .where(and(eq(interview.projectId, project.id), stopped ? undefined : notExists(unseen)))
  await deps.db
    .update(interview)
    .set({ ending: '', closing: '' })
    .where(and(eq(interview.projectId, project.id), eq(interview.status, 'open')))
  if (stopped) await leaveQuestionsOpen(deps, project)
}

/**
 * Once the last question set aside is settled, when nothing else is left: the
 * interviewer reads the answers and ends it, or asks what they leave unclear.
 * It just ends when the client asked to stop, when there is no money for
 * another turn, and in a trial, where the summary is written from the answers.
 */
async function wrapUp(deps: Deps & { model: Model }, project: Project, row: Row, spent: boolean, retry = false) {
  const waiting = await waitingAside(deps, project.id)
  const trial = Boolean(project.trial)
  if (waiting.length || !(row.ending || (trial && spent))) return
  if (row.ending === 'covered' && !trial && !spent) {
    try {
      return await takeTurn(deps, project)
    } catch (error) {
      // Nothing is left to change and send again, so it might never get past this. The answers are all there without it.
      const { cause } = error as TRPCError
      if (!(cause instanceof TurnFailed) || (cause.reason === 'broken' && !retry)) throw error
    }
  }
  await end(deps, project, row.closing || CLOSING)
}

/** Ends the interview without a model call. Whatever wasn't settled stays on record as open. */
async function end(deps: Deps, project: Project, closing: string) {
  // First, so that when this is cut short the next visit ends it, rather than ask more.
  await deps.db.update(interview).set({ ending: 'stopped', closing }).where(eq(interview.projectId, project.id))
  await leaveQuestionsOpen(deps, project)
  const state = await loadState(deps, project)
  for (const t of state.topics) if (t.status === 'todo' || t.status === 'active') t.status = 'open'
  await saveState(deps, project.id, state)
  await recordAsOpen(deps, project, await waitingAside(deps, project.id))
  // The document is written from every answer, and another round starts from that. A trial has none, so if it goes
  // on as a project, the interviewer still has to hear of these.
  if (!project.trial) {
    const unread = and(eq(exchange.projectId, project.id), eq(exchange.late, 'unread'))
    await deps.db.update(exchange).set({ late: '', draft: '', choice: '' }).where(unread)
  }
  await deps.db
    .update(interview)
    .set({ status: 'finished', ending: '', closing })
    .where(and(eq(interview.projectId, project.id), eq(interview.status, 'open')))
}

/**
 * Settles questions set aside that the client can't answer: each goes on record
 * as open, and what was typed or attached for it, never sent, is deleted. One
 * statement, so none is recorded twice or left with a file that looks sent.
 */
async function recordAsOpen(deps: Deps, project: Project, questions: Exchange[]) {
  if (!questions.length) return
  const { items } = await loadState(deps, project)
  // Past the record limit too: dropped, the owner would never hear of it.
  const recorded = deps.db.$with('recorded').as(
    deps.db
      .insert(interviewItem)
      .values(
        questions.map((q, i) => ({
          projectId: project.id,
          ref: `f${items.length + i + 1}`,
          position: items.length + i,
          topicRef: q.topicRef,
          kind: 'question' as const,
          text: q.question,
        })),
      )
      .returning({ ref: interviewItem.ref }),
  )
  const unsent = deps.db.$with('unsent').as(
    deps.db
      .delete(attachment)
      .where(
        and(
          eq(attachment.projectId, project.id),
          inArray(
            attachment.exchangeNumber,
            questions.map((q) => q.number),
          ),
        ),
      )
      .returning({ id: attachment.id }),
  )
  await deps.db
    .with(recorded, unsent)
    .update(exchange)
    .set({ answer: LEFT_OPEN, draft: '', choice: '', answeredAt: new Date(), late: 'unread' })
    .where(theQuestions(project.id, questions))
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

/** Checks everything an interviewer turn needs, and hands `work` the lock. `spent` when there is no money for a turn. */
async function turnFor(
  deps: Deps,
  clientId: string,
  projectId: string,
  work: (deps: Deps & { model: Model }, project: Project, row: Row, spent: boolean) => Promise<void>,
) {
  const project = await clientProject(deps.db, clientId, projectId)
  const { model } = deps
  if (!model) throw refuse('The interview isn’t ready yet.')
  await alone(deps, projectId, async (row) => {
    if (row.status === 'finished') return
    const trial = Boolean(await trialOf(deps.db, projectId))
    await addOwnersTopics(deps, projectId, trial, project.kind)
    await work({ ...deps, model }, { ...project, trial }, row, await spentUp(deps, row, trial))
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
  return turnFor(deps, clientId, projectId, async (deps, project, row, spent) => {
    const { session, asked } = await latest(deps, projectId)
    const again = () =>
      deps.db
        .update(interviewSession)
        .set({ endedAt: null, lastActivityAt: new Date() })
        .where(eq(interviewSession.id, session!.id))
    if (onlyAsideLeft(row, Boolean(project.trial), spent, await waitingAside(deps, projectId))) {
      await again()
      return
    }
    // They were all settled, but the turn after that failed or was cut short.
    if (row.ending) return wrapUp(deps, project, row, spent, true)
    if (spent) return
    // Already at a question, under the same instructions: nothing to do.
    const context = await agentContext(deps.db, projectId)
    if (onScreen(session, asked) && session!.version === versionOf(deps.model, context, systemFor(project))) return
    // Something typed or attached belongs to the question it was for, so that one comes back as it was.
    // Not across rounds: a question left from before the owner reopened it has had its day.
    const { reopenedAt } = row
    const old = reopenedAt && session && session.startedAt < reopenedAt
    const open = session && !old && asked?.sessionId === session.id && isOpen(asked)
    // In a trial it always does, so leaving and coming back doesn't use up a question.
    if (open && (project.trial || asked.draft || asked.choice || (await hasFiles(deps, projectId, asked.number)))) {
      await again()
      return
    }
    await takeTurn(deps, project)
  })
}

/**
 * Where an answer is to go, or null when there is nothing to do: a second
 * press, or one set off by a page left behind. Throws what stands in the way,
 * before anything is written, so `save` and `answer` turn away the same ones.
 */
async function destination(deps: Deps, project: Project, input: z.infer<typeof answerInput>) {
  const { session, asked } = await latest(deps, project.id)
  const [question] = await deps.db.select().from(exchange).where(theQuestion(project.id, input.question))
  if (!session || !asked || !question) return null
  const text = answerText(input)
  if (question.answer !== null) {
    // A second press: show where things are instead. Other words, from a tab left behind, mustn't vanish unsaid.
    if (text === question.answer || (input.skipped && !text)) return null
    throw refuse('This question already has an answer, maybe from another tab.')
  }
  if (!input.skipped && project.trial && text.length > TRIAL_ANSWER_LIMIT) {
    throw refuse(`Keep it under ${TRIAL_ANSWER_LIMIT} characters.`)
  }
  // Sending takes the files along, so they have to be the ones on the page.
  if (!input.skipped) {
    const files = await filesFor(deps, project.id, [question])
    const seen = input.files
    if (seen && (seen.length !== files.length || files.some((f) => !seen.includes(f.id)))) {
      throw refuse('The files here have changed, maybe in another tab. Look again first.')
    }
    // An older page can't show what was added once it was set aside.
    if (!seen && question.setAsideAt && files.length) {
      throw refuse('There’s a file with this question. Reload this page to see it before you send.')
    }
  }
  // Replaced by a later one.
  if (!question.setAsideAt && question.number !== asked.number) {
    if (text) throw refuse('That question has moved on.')
    return null
  }
  return { session, asked, question, text }
}

/**
 * The first half of sending an answer: stores the words, so the page can say
 * they're saved while `answer` thinks of the next question. Under the lock, so
 * another tab can't write over them while a turn is under way. Whether it did.
 */
export async function save(deps: Deps, clientId: string, projectId: string, input: z.infer<typeof answerInput>) {
  const project = await clientProject(deps.db, clientId, projectId)
  const trial = Boolean(await trialOf(deps.db, projectId))
  return alone(deps, projectId, async (row) => {
    if (row.status !== 'open' || input.skipped) return false
    const found = await destination(deps, { ...project, trial }, input)
    if (!found) return false
    // Words are only safe where a later visit will show them. One set aside waits for it. The question on screen is
    // replaced or passed over if it is from another session or from before a reopening, or the interview is ending,
    // or a trial has no money left to go on with.
    const { question, session } = found
    const old = question.sessionId !== session.id || (row.reopenedAt && session.startedAt < row.reopenedAt)
    if (!question.setAsideAt && (old || row.ending || (trial && (await spentUp(deps, row, trial))))) return false
    // The project can be deleted meanwhile, which takes no lock.
    return keepTyped(deps, projectId, { question: input.question, draft: input.text, choice: input.choice })
  })
}

export function answer(deps: Deps, clientId: string, projectId: string, input: z.infer<typeof answerInput>) {
  return turnFor(deps, clientId, projectId, async (deps, project, row, spent) => {
    const found = await destination(deps, project, input)
    if (!found) return
    const { session, asked, question, text } = found
    // A page from before questions could be set aside doesn't say which files it shows. When it skips, it sends blanks.
    const { draft, choice } = question
    const typed =
      input.skipped && !input.files && !text ? { draft, choice } : { draft: input.text, choice: input.choice }
    if (question.setAsideAt) {
      if (input.skipped) {
        // Only a page from before questions could be set aside offers this for one that has come back.
        if (onlyAsideLeft(row, Boolean(project.trial), spent, [question])) {
          throw refuse('Reload this page to see what you set aside.')
        }
        // Setting it aside twice changes nothing, least of all what was kept the first time.
        if (!text || (input.text === question.draft && input.choice === question.choice)) return
        throw refuse('You already set this question aside, maybe in another tab.')
      }
      // What was typed stays until the interviewer has read it, in case it can't be.
      await deps.db
        .update(exchange)
        .set({ ...typed, answer: text, answeredAt: new Date(), setAsideAt: null, late: 'unread' })
        .where(theQuestion(projectId, question.number))
      return wrapUp(deps, project, row, spent)
    }
    // The last question of a trial needs no next one, so this is kept without a call. Nor does one from a tab still
    // showing it when they had said they were done, but that was cut short.
    if (row.ending || (project.trial && asked.number >= TRIAL_QUESTIONS)) {
      const { ending: why, closing } = row
      const ending = why ? { ending: why, closing } : { ending: 'covered' as const, closing: TRIAL_CLOSING }
      const over = deps.db
        .$with('over')
        .as(
          deps.db
            .update(interview)
            .set(ending)
            .where(eq(interview.projectId, projectId))
            .returning({ projectId: interview.projectId }),
        )
      // One statement: with the last question gone and no end in sight, it would ask a ninth.
      await deps.db
        .with(over)
        .update(exchange)
        .set({ ...typed, ...settled(input.skipped ? null : text) })
        .where(theQuestion(projectId, asked.number))
      return wrapUp(deps, project, { ...row, ...ending }, spent)
    }
    // With no money for the next question, a trial sums up what it has, this answer too. Otherwise it waits for more.
    const now = spent && project.trial ? { ...typed, ...settled(input.skipped ? null : text) } : typed
    await deps.db.update(exchange).set(now).where(theQuestion(projectId, asked.number))
    if (spent) return
    const said: Said = input.skipped
      ? { answer: null, ...typed }
      : { answer: text, files: await filesFor(deps, projectId, [asked]) }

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

    const { askId, results } = pending ?? { askId: '', results: [] }
    try {
      await takeTurn(deps, project, said, carryOn ? { session, history, pending: { askId, results } } : undefined)
    } catch (error) {
      // A trial whose money went on that sums up what it has, and this is part of it.
      if (!project.trial || !(await spentUp(deps, (await interviewRow(deps, projectId))!, true))) throw error
      await deps.db
        .update(exchange)
        .set({ ...typed, ...settled(said.answer) })
        .where(and(theQuestion(projectId, asked.number), isNull(exchange.answer)))
    }
  })
}

/**
 * "I still don't know", for a question that was set aside. It goes on record as
 * open. `sure` when they were told that what they put there will be deleted.
 */
export function leaveOpen(deps: Deps, clientId: string, projectId: string, number: number, sure: boolean) {
  return turnFor(deps, clientId, projectId, async (deps, project, row, spent) => {
    const question = (await waitingAside(deps, projectId)).find((q) => q.number === number)
    // A second press, or answered in another tab.
    if (!question) return
    if (!sure && (question.draft || question.choice || (await hasFiles(deps, projectId, number)))) {
      throw refuse('There’s more here than you saw, maybe from another tab. Look again first.')
    }
    await recordAsOpen(deps, project, [question])
    await wrapUp(deps, project, row, spent)
  })
}

function endsAsking(history: ModelMessage[], askId: string) {
  const last = history.at(-1)
  if (last?.role !== 'assistant' || !Array.isArray(last.content)) return false
  return last.content.some((b) => b.type === 'tool_use' && b.id === askId)
}

type Typed = z.infer<typeof typedInput>

/** Whether it was kept: there may be no question left to keep it with. */
async function keepTyped(deps: Deps, projectId: string, { question, draft, choice }: Typed) {
  if (draft === undefined) return false
  const kept = await deps.db
    .update(exchange)
    .set({ draft, choice: choice ?? '' })
    .where(
      and(
        theQuestion(projectId, question),
        isNull(exchange.answer),
        // An older page sends a blank one whether or not they cleared it. It mustn't wipe what was set aside.
        draft || choice !== undefined ? undefined : isNull(exchange.setAsideAt),
      ),
    )
    .returning({ number: exchange.number })
  return kept.length > 0
}

/** Keeps what is typed for a question while they look at another one. */
export async function keep(deps: Deps, clientId: string, projectId: string, typed: Typed) {
  await clientProject(deps.db, clientId, projectId)
  await keepTyped(deps, projectId, typed)
  return view(deps, clientId, projectId)
}

/** Save and exit: what's typed is kept, and the next visit opens with a recap. */
export async function pause(deps: Deps, clientId: string, projectId: string, typed: Typed) {
  await clientProject(deps.db, clientId, projectId)
  await keepTyped(deps, projectId, typed)
  await deps.db
    .update(interviewSession)
    .set({ endedAt: new Date() })
    .where(and(eq(interviewSession.projectId, projectId), isNull(interviewSession.endedAt)))
  return view(deps, clientId, projectId)
}

/**
 * The client says they're done. What wasn't covered stays open. No model call,
 * so it always works. `setAside` is what they were told would be left open,
 * and deleted. An older page tells them nothing of the kind.
 */
export async function finish(deps: Deps, clientId: string, projectId: string, setAside?: number[]) {
  const project = await clientProject(deps.db, clientId, projectId)
  const trial = Boolean(await trialOf(deps.db, projectId))
  await alone(deps, projectId, async (row) => {
    // A second press must leave a question the owner has added since for the next round.
    if (row.status !== 'open') return
    if ((await waitingAside(deps, projectId)).some((q) => !setAside?.includes(q.number))) {
      throw refuse(
        setAside
          ? 'You set something aside since, maybe in another tab. Look again first.'
          : 'You set something aside. Reload this page to see it before you finish.',
      )
    }
    await end(deps, { ...project, trial }, CLOSING)
  })
  return view(deps, clientId, projectId)
}

/** The question a file is being added to or taken from: the newest one, or one set aside, still unanswered. */
async function openQuestion(deps: Deps, projectId: string, number: number) {
  const { asked } = await latest(deps, projectId)
  if (asked?.number === number && asked.answer === null) return
  const waiting = await waitingAside(deps, projectId)
  if (!waiting.some((q) => q.number === number)) throw refuse('That question has moved on.')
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
