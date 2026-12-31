import { createHash } from 'node:crypto'
import { TRPCError } from '@trpc/server'
import { and, asc, count, eq, isNull, sum } from 'drizzle-orm'
import type { z } from 'zod'
import type { ProjectKind, ShownLine } from './app-summary.js'
import { versionOf, type Pending } from './agent/engine.js'
import type { ModelMessage } from './agent/model.js'
import { progress, startingTopics, TOPIC_LIMIT } from './agent/state.js'
import { looksRight, seal } from './attachments.js'
import { schema } from './db/client.js'
import { answerText, LIMITS, TEXT_TYPES, type answerInput, type fileInput, type keptInput } from './inputs.js'
import {
  alone,
  filesFor,
  interviewRow,
  latest,
  loadState,
  refuse,
  spentUp,
  theQuestion,
  waitingAside,
  type Exchange,
  type Project,
  type Row,
  type Session,
} from './interview-store.js'
import { CLOSING, end, recordAsOpen, settled, systemFor, takeTurn, wrapUp, type Said } from './interview-turn.js'
import { agentContext, checkedApp, clientProject, type Deps } from './projects.js'
import { TRIAL_ANSWER_LIMIT, TRIAL_QUESTIONS, TRIAL_TOPICS } from './trial-limits.js'
import { trialOf } from './trial-store.js'

/** The interview as the client drives it: start, answer, leave, come back, finish. */

const { interview, interviewSession, interviewMessage, interviewTopic, exchange, attachment } = schema

/** After this long, coming back starts a new session, with a recap. */
export const IDLE_MS = 4 * 60 * 60 * 1000
/** A session's history is started afresh after this many answers. */
export const SESSION_ANSWERS = 40

const TRIAL_CLOSING = 'Thanks. That’s all the questions.'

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
  | { stage: 'unavailable' }
  | { stage: 'paused' | 'budget'; revision: string }
  /** `app` is what an existing app does today, for the client to read before the first question. */
  | { stage: 'intro'; app?: ShownLine[] }
  | { stage: 'finished'; closing: string }
  | (Asked & {
      stage: 'question'
      /** Stands for everything here that they could change. A step sends back the one its page shows. */
      revision: string
      recap: string[]
      progress: { done: number; total: number; current: string }
      /**
       * Not empty when there is nothing more to ask, so this is one they set
       * aside: because the interviewer is done, or because the client is.
       */
      back: Row['ending']
      /** The others they set aside, in the order they were asked. */
      setAside: Asked[]
    })
)

const fresh = (session: Session) => !session.endedAt && Date.now() - session.lastActivityAt.getTime() < IDLE_MS

/** Whether the newest question is still to be answered. One set aside has made way for the next. */
const isOpen = (asked: Exchange) => asked.answer === null && !asked.setAsideAt

/**
 * What is still theirs to answer: the newest question, and those they set
 * aside. The newest isn't once the interview is ending, or if it is from before
 * the owner reopened it, or from a session that has made way for another.
 *
 * `revision` changes with anything a page shows of these, and with nothing
 * else. It is worked out rather than counted, so no change can forget to.
 */
async function standing(deps: Deps, projectId: string, row: Row) {
  const { session, asked } = await latest(deps, projectId)
  const old = row.reopenedAt && session && session.startedAt < row.reopenedAt
  const theirs = asked && isOpen(asked) && asked.sessionId === session?.id && !old && !row.ending
  const current = theirs ? asked : undefined
  const waiting = await waitingAside(deps, projectId)
  const open = current ? [current, ...waiting] : waiting
  const files = await filesFor(deps, projectId, open)
  const shown = open.map((q) => [
    q.number,
    Boolean(q.setAsideAt),
    q.late,
    q.draft,
    q.choice,
    files.filter((f) => f.number === q.number).map((f) => f.id),
  ])
  const revision = createHash('sha256')
    .update(JSON.stringify([row.status, row.round, row.ending, shown]))
    .digest('hex')
    .slice(0, 16)
  return { session, current, waiting, open, files, revision }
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
  const { session, current, waiting, files, revision } = await standing(deps, projectId, row)
  const spent = await spentUp(deps, row, trial)
  const back = onlyAsideLeft(row, trial, spent, waiting)
  // Once the interviewer is done, no money is needed to end it.
  if (spent && !back && !row.ending) return { ...names, stage: 'budget', revision }
  if (!session) return intro()
  // One that is ending with nothing waiting was cut short, and coming back ends it.
  const asked = back ? waiting.shift() : current
  if (!asked || !fresh(session)) return { ...names, stage: 'paused', revision }
  const state = await loadState(deps, project)
  const shown = ({ number, question, why, choices, draft, choice, late }: Exchange): Asked => ({
    number,
    question,
    why,
    choices,
    draft,
    choice,
    files: files.filter((f) => f.number === number).map(({ id, name }) => ({ id, name })),
    returned: late === 'returned',
  })
  return {
    ...names,
    ...shown(asked),
    stage: 'question',
    revision,
    recap: asked.recap,
    // A trial counts questions, since that is what it has a set number of.
    progress: trial
      ? { done: asked.number - 1, total: TRIAL_QUESTIONS, current: '' }
      : progress(state.topics, asked.topicRef),
    back,
    setAside: waiting.map(shown),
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

/** A step that wasn't taken. The page keeps what was typed, and looks again. */
const outOfDate = () =>
  new TRPCError({
    code: 'PRECONDITION_FAILED',
    message: 'This page was out of date, so that press did nothing. Here’s where things stand now.',
  })

async function theirProject(deps: Deps, clientId: string, projectId: string): Promise<Project> {
  const project = await clientProject(deps.db, clientId, projectId)
  return { ...project, trial: Boolean(await trialOf(deps.db, projectId)) }
}

type Here = Awaited<ReturnType<typeof standing>> & { project: Project; row: Row }

/**
 * The one way the client changes anything, apart from starting: alone, and only
 * from a page that shows where things stand. From any other, nothing is done.
 */
async function fromPage(
  deps: Deps,
  clientId: string,
  projectId: string,
  revision: string,
  work: (here: Here) => Promise<unknown>,
) {
  const project = await theirProject(deps, clientId, projectId)
  await alone(deps, projectId, async (row) => {
    const now = await standing(deps, projectId, row)
    if (now.revision !== revision) throw outOfDate()
    await work({ ...now, project, row })
  })
  return view(deps, clientId, projectId)
}

function withModel(deps: Deps) {
  const { model } = deps
  if (!model) throw refuse('The interview isn’t ready yet.')
  return { ...deps, model }
}

/** Before anything that can lead to a turn. Whether there is no money for one. */
async function beforeTurn(deps: Deps, project: Project, row: Row) {
  const trial = Boolean(project.trial)
  await addOwnersTopics(deps, project.id, trial, project.kind)
  return spentUp(deps, row, trial)
}

/** Opens the first session, or a new one for someone coming back. It only shows where things stand, so any page can. */
export async function start(anyDeps: Deps, clientId: string, projectId: string) {
  const deps = withModel(anyDeps)
  const project = await theirProject(deps, clientId, projectId)
  await alone(deps, projectId, async (row) => {
    if (row.status === 'finished') return
    const spent = await beforeTurn(deps, project, row)
    const { session, current, waiting, files } = await standing(deps, projectId, row)
    const again = () =>
      deps.db
        .update(interviewSession)
        .set({ endedAt: null, lastActivityAt: new Date() })
        .where(eq(interviewSession.id, session!.id))
    if (onlyAsideLeft(row, Boolean(project.trial), spent, waiting)) {
      await again()
      return
    }
    // They were all settled, but the turn after that failed or was cut short.
    if (row.ending) return wrapUp(deps, project, row, spent, true)
    if (spent) return
    // Already at a question, under the same instructions: nothing to do.
    const context = await agentContext(deps.db, projectId)
    const version = versionOf(deps.model, context, systemFor(project))
    if (current && fresh(session!) && session!.version === version) return
    // Something typed or attached belongs to the question it was for, so that one comes back as it was.
    // In a trial it always does, so leaving and coming back doesn't use up a question.
    const begun = current && (current.draft || current.choice || files.some((f) => f.number === current.number))
    if (current && (project.trial || begun)) {
      await again()
      return
    }
    await takeTurn(deps, project)
  })
  return view(deps, clientId, projectId)
}

type Kept = z.infer<typeof keptInput>

/** Stores what is typed and picked for a question, so the page can call it saved. */
export function keep(deps: Deps, clientId: string, projectId: string, revision: string, typed: Kept) {
  return fromPage(deps, clientId, projectId, revision, async ({ open }) => {
    const { question, draft, choice } = typed
    if (!open.some((q) => q.number === question)) throw outOfDate()
    await deps.db.update(exchange).set({ draft, choice }).where(theQuestion(projectId, question))
  })
}

/** Sends what was kept for a question, or sets the question aside with it. */
export function answer(
  anyDeps: Deps,
  clientId: string,
  projectId: string,
  revision: string,
  { question: number, skipped }: z.infer<typeof answerInput>,
) {
  const deps = withModel(anyDeps)
  return fromPage(deps, clientId, projectId, revision, async ({ project, row, session, open, files }) => {
    const question = open.find((q) => q.number === number)
    // It is set aside already, or was never asked.
    if (!session || !question || (skipped && question.setAsideAt)) throw outOfDate()
    const text = answerText({ choice: question.choice, text: question.draft })
    if (!skipped && !text) throw refuse('Pick an answer or type one.')
    if (!skipped && project.trial && text.length > TRIAL_ANSWER_LIMIT) {
      throw refuse(`Keep it under ${TRIAL_ANSWER_LIMIT} characters.`)
    }
    const spent = await beforeTurn(deps, project, row)
    const said: Said = skipped
      ? { answer: null }
      : { answer: text, files: files.filter((f) => f.number === question.number) }

    if (question.setAsideAt) {
      // What was typed stays until the interviewer has read it, in case it can't be.
      await deps.db
        .update(exchange)
        .set({ answer: text, answeredAt: new Date(), setAsideAt: null, late: 'unread' })
        .where(theQuestion(projectId, question.number))
      return wrapUp(deps, project, row, spent)
    }
    // The last question of a trial needs no next one, so this is kept without a call.
    if (project.trial && question.number >= TRIAL_QUESTIONS) {
      const ending = { ending: 'covered' as const, closing: TRIAL_CLOSING }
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
      await deps.db.with(over).update(exchange).set(settled(said.answer)).where(theQuestion(projectId, question.number))
      return wrapUp(deps, project, { ...row, ...ending }, spent)
    }
    const settle = () =>
      deps.db.update(exchange).set(settled(said.answer)).where(theQuestion(projectId, question.number))
    if (spent) {
      // A trial sums up what it has, this answer too. Otherwise it waits, as kept, for more money.
      if (project.trial) await settle()
      return
    }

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
      fresh(session) &&
      session.version === versionOf(deps.model, context, systemFor(project)) &&
      session.answers < SESSION_ANSWERS &&
      pending?.number === question.number &&
      endsAsking(history, pending.askId)

    const { askId, results } = pending ?? { askId: '', results: [] }
    try {
      await takeTurn(deps, project, said, carryOn ? { session, history, pending: { askId, results } } : undefined)
    } catch (error) {
      // A trial whose money went on that sums up what it has, and this is part of it.
      if (!project.trial || !(await spentUp(deps, (await interviewRow(deps, projectId))!, true))) throw error
      await settle()
    }
  })
}

function endsAsking(history: ModelMessage[], askId: string) {
  const last = history.at(-1)
  if (last?.role !== 'assistant' || !Array.isArray(last.content)) return false
  return last.content.some((b) => b.type === 'tool_use' && b.id === askId)
}

/**
 * "I still don't know", for a question that was set aside. It goes on record as
 * open, and what was typed or attached for it is deleted.
 */
export function leaveOpen(anyDeps: Deps, clientId: string, projectId: string, revision: string, number: number) {
  const deps = withModel(anyDeps)
  return fromPage(deps, clientId, projectId, revision, async ({ project, row, waiting }) => {
    const question = waiting.find((q) => q.number === number)
    if (!question) throw outOfDate()
    const spent = await beforeTurn(deps, project, row)
    await recordAsOpen(deps, project, [question])
    await wrapUp(deps, project, row, spent)
  })
}

/** Leaves the interview where it is. The next visit opens with a recap. */
export function pause(deps: Deps, clientId: string, projectId: string, revision: string) {
  return fromPage(deps, clientId, projectId, revision, () =>
    deps.db
      .update(interviewSession)
      .set({ endedAt: new Date() })
      .where(and(eq(interviewSession.projectId, projectId), isNull(interviewSession.endedAt))),
  )
}

/** The client says they're done. What wasn't covered stays open. No model call, so it always works. */
export function finish(deps: Deps, clientId: string, projectId: string, revision: string) {
  return fromPage(deps, clientId, projectId, revision, ({ project }) => end(deps, project, CLOSING))
}

export async function attach(
  deps: Deps,
  clientId: string,
  projectId: string,
  revision: string,
  question: number,
  file: z.infer<typeof fileInput>,
) {
  const data = Buffer.from(file.data, 'base64')
  if (!data.length) throw refuse('That file is empty.')
  if (data.length > LIMITS.fileBytes) throw refuse('That file is over 3 MB.')
  if (!looksRight(file.type, data)) throw refuse('That file doesn’t look like what its name says.')
  if (TEXT_TYPES.includes(file.type) && data.length > LIMITS.textFileBytes) {
    throw refuse('That text file is over 200 KB.')
  }
  return fromPage(deps, clientId, projectId, revision, async ({ project, open }) => {
    if (project.trial) throw refuse('Files can’t be attached in a trial.')
    if (!open.some((q) => q.number === question)) throw outOfDate()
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
}

/** Only before the answer it belongs to is sent: after that it is part of the history. */
export function removeFile(deps: Deps, clientId: string, projectId: string, revision: string, fileId: string) {
  return fromPage(deps, clientId, projectId, revision, async ({ files }) => {
    if (!files.some((f) => f.id === fileId)) throw outOfDate()
    await deps.db.delete(attachment).where(and(eq(attachment.id, fileId), eq(attachment.projectId, projectId)))
  })
}
