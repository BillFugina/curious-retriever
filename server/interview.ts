import { and, asc, count, desc, eq, isNotNull, isNull, sql, sum } from 'drizzle-orm'
import type { z } from 'zod'
import type { ProjectKind, ShownLine } from './app-summary.js'
import { versionOf, type Pending } from './agent/engine.js'
import type { Model, ModelMessage } from './agent/model.js'
import { progress, startingTopics, TOPIC_LIMIT } from './agent/state.js'
import { looksRight, seal } from './attachments.js'
import { schema } from './db/client.js'
import { answerText, LIMITS, TEXT_TYPES, type answerInput, type fileInput, type typedInput } from './inputs.js'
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

const fresh = (session: Session) => !session.endedAt && Date.now() - session.lastActivityAt.getTime() < IDLE_MS

/** Whether the newest question is still to be answered. One set aside has made way for the next. */
const isOpen = (asked: Exchange) => asked.answer === null && !asked.setAsideAt

/** The question on screen: the newest one, still open, in a session that is still going. */
function onScreen(session: Session | undefined, asked: Exchange | undefined) {
  if (!session || !asked || !isOpen(asked) || asked.sessionId !== session.id || !fresh(session)) return null
  return asked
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
    draft,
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
