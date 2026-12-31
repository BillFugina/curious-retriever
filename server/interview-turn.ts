import { randomUUID } from 'node:crypto'
import { TRPCError } from '@trpc/server'
import { and, asc, desc, eq, inArray, isNotNull, notExists, sql, type SQL } from 'drizzle-orm'
import type { Anthropic } from '@anthropic-ai/sdk'
import { runTurn, TurnFailed, versionOf, type Pending, type Turn } from './agent/engine.js'
import type { Model, ModelMessage } from './agent/model.js'
import { briefFor, CHANGES_SYSTEM, SET_ASIDE, SYSTEM, TRIAL_SYSTEM, wentBack } from './agent/prompt.js'
import { isDue, review, REVIEW_MS, type ReviewStage } from './agent/reviewer.js'
import {
  addFollowUps,
  isRequired,
  leaveFollowUpsOpen,
  recordAsOpen,
  startingTopics,
  TOPIC_LIMIT,
  type State,
} from './agent/state.js'
import { contentBlock, unseal } from './attachments.js'
import { latestDocument } from './document-store.js'
import { schema, together, type Db, type Write } from './db/client.js'
import type { FileType } from './inputs.js'
import {
  budgetOf,
  filesFor,
  latest,
  LEFT_OPEN,
  loadState,
  refuse,
  sentFiles,
  spend,
  stateWrites,
  theQuestion,
  theQuestions,
  transcriptFor,
  type Context,
  type Exchange,
  type Project,
  type Row,
  type Session,
} from './interview-store.js'
import { agentContext, type Deps } from './projects.js'
import { TRIAL_QUESTIONS, TRIAL_TOPICS } from './trial-limits.js'

/** One turn of the interviewer: what it is sent, and what is stored of its reply. And how the interview ends. */

const { interview, interviewSession, interviewMessage, exchange, attachment, ownerQuestion } = schema

const RECENT = 6
/** Model calls must be over this soon into a request, leaving time to store the turn (vercel.json). */
const MODEL_MS = 270 * 1000
/** A reading leaves the interviewer at least this long to ask the next question. */
const AFTER_REVIEW_MS = 60 * 1000
/** With less time than this, a reading isn't worth starting. */
const LEAST_REVIEW_MS = 15 * 1000

export const CLOSING = 'Thank you. What we didn’t get to is noted as still open.'

export const systemFor = (project: Project) =>
  project.trial ? TRIAL_SYSTEM : project.kind === 'changes' ? CHANGES_SYSTEM : SYSTEM

/** An interview as a step finds it, under the project's lock, so only that step changes it. */
export type Here = { project: Project; row: Row } & Awaited<ReturnType<typeof latest>>

/**
 * The same with everything a turn or an ending goes by. It is loaded once and
 * handed on, so all of a step goes by the same facts. What the owner writes
 * meanwhile is for the next one.
 */
export type Loaded = Here & { context: Context; state: State }

export async function load(deps: Deps, here: Here): Promise<Loaded> {
  const context = await agentContext(deps.db, here.project.id)
  return { ...here, context, state: await loadState(deps, here.project, context) }
}

/** What a session started with. It can't go on once this has changed. */
export const versionFor = (model: Model, { project, context }: Loaded) => versionOf(model, context, systemFor(project))

/** The owner's questions that aren't on record yet. */
const untaken = (deps: Deps, projectId: string) =>
  deps.db
    .select()
    .from(ownerQuestion)
    .where(and(eq(ownerQuestion.projectId, projectId), eq(ownerQuestion.itemRef, '')))
    .orderBy(asc(ownerQuestion.createdAt), asc(ownerQuestion.id))

type Taken = { id: string; ref: string }

/**
 * Puts what the owner has asked for since on record: any new topics, or the
 * whole list the first time, and these questions, as follow-ups. Returns the
 * ref each question got, for `takenIn` to store.
 */
function takeIn(state: State, { project, context }: Loaded, questions: (typeof ownerQuestion.$inferSelect)[]): Taken[] {
  const have = new Set(state.topics.map((t) => t.title))
  const first = project.trial ? TRIAL_TOPICS : startingTopics(context.topics, project.kind).map((t) => t.title)
  const added = have.size ? context.topics.filter((title) => !have.has(title)) : first
  for (const title of added.slice(0, TOPIC_LIMIT - state.topics.length)) {
    const required = isRequired(title, context.topics)
    state.topics.push({ ref: `t${state.topics.length + 1}`, title, status: 'todo', required })
  }
  return questions.flatMap((q) => {
    const topicRef = state.topics.find((t) => t.title === q.topic)?.ref ?? ''
    // The owner's questions are taken even when the records are full: dropped, one would never be asked.
    const [item] = addFollowUps(state, [{ topicRef, question: q.text, missing: '' }], Infinity)
    return item ? [{ id: q.id, ref: item.ref }] : []
  })
}

const takenIn = (tx: Db, taken: Taken[]): Write[] =>
  taken.map(({ id, ref }) => tx.update(ownerQuestion).set({ itemRef: ref }).where(eq(ownerQuestion.id, id)))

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

/** One reading by the reviewer, if one is due. It never stops the interview: on failure, `ok` is false. */
async function readBack(
  deps: Deps & { model: Model },
  { project, row, context }: Loaded,
  stage: ReviewStage,
  state: State,
  until: number,
  setAside: Exchange[],
  current?: Answered,
) {
  const timeMs = Math.min(REVIEW_MS, until - Date.now() - AFTER_REVIEW_MS)
  if (timeMs < LEAST_REVIEW_MS || row.costMicros >= budgetOf(deps) * 1e6) return null
  const transcript = await transcriptFor(
    deps,
    project.id,
    current && { question: current.question, answer: current.answer },
  )
  if (!isDue(stage, row.reviewPasses, transcript.length - row.reviewedAnswers)) return null
  const result = await review(deps.model, {
    stage,
    about: context.about,
    notes: context.notes,
    app: context.app,
    state,
    transcript,
    files: await sentFiles(deps, project.id, current?.number),
    setAside: setAside.map((e) => e.question),
    timeMs,
  })
  // Read before the interviewer has taken it, the answer on its way may yet be replaced by another.
  const read = transcript.length - (stage === 'between' && current ? 1 : 0)
  return { ...result, counted: { reviewPasses: row.reviewPasses + 1, reviewedAnswers: read } }
}

type Counted = { reviewPasses: number; reviewedAnswers: number }
/** What the client did with the question on screen. No answer means they set it aside, and nothing of it is sent. */
export type Said = { answer: string; files: { id: string }[] } | { answer: null }

type Reply = { session: Session; history: ModelMessage[]; pending: Pending }
/** The answer on its way. It isn't stored yet. */
type Answered = { number: number; question: string; answer: string }

/** What a turn hands the interviewer, besides what is on record. */
interface Handed {
  said?: Said
  current?: Answered
  /** The files with the answer on its way, and with the late ones. */
  files: { id: string }[]
  lateFiles: { id: string; name: string; number: number }[]
  /** Those still waiting, with the one just set aside last. */
  aside: Exchange[]
  /** The owner's questions put on record for this turn. */
  taken: Taken[]
}

/**
 * Takes one turn and stores it. With `reply` it goes on in the session that
 * asked the question; without, it opens a new one. Either way it hands over the
 * answers to questions set aside that the interviewer hasn't read yet.
 */
export async function takeTurn(deps: Deps & { model: Model }, here: Loaded, said?: Said, reply?: Reply) {
  const until = Date.now() + MODEL_MS
  const { project, row, asked, waiting, unread } = here
  const state = structuredClone(here.state)
  const handed: Handed = {
    said,
    current:
      asked && said?.answer != null
        ? { number: asked.number, question: asked.question, answer: said.answer }
        : undefined,
    files: said?.answer != null ? said.files : [],
    lateFiles: await filesFor(deps, project.id, unread),
    aside: asked && said?.answer === null ? [...waiting, asked] : waiting,
    // Only a new session is briefed, and anything new from the owner always opens one.
    taken: reply ? [] : takeIn(state, here, await untaken(deps, project.id)),
  }
  const read = (stage: ReviewStage, latestState: State) =>
    readBack(deps, here, stage, latestState, until, handed.aside, handed.current)

  // A new session is when the reviewer reads what the last one covered, so its follow-ups are in the brief.
  // A trial is too short for a second reader. And when this is to be the last session, it is read as it ends.
  const between = reply || project.trial || row.ending ? null : await read('between', state)
  if (between) {
    await spend(deps, project.id, between.costUsd)
    if (between.ok) {
      addFollowUps(state, between.followUps)
      // Stored now, so it needn't be paid for again if the turn fails.
      await together(deps.db, (tx) => [
        ...stateWrites(tx, project.id, state),
        ...takenIn(tx, handed.taken),
        setInterview(tx, project.id, between.counted),
      ])
    }
  }

  const message = reply ? replyMessage(here, handed, reply) : await openingMessage(deps, here, handed, state)
  // Counted only once the turn is stored, so the follow-ups it queued aren't lost with a failed one.
  let counted: Counted | undefined
  let turn: Turn
  try {
    const sent = await withFiles(deps, project.id, [...(reply?.history ?? []), message])
    turn = await runTurn(deps.model, {
      history: sent.slice(0, -1),
      message: sent.at(-1)!,
      state,
      until,
      system: systemFor(project),
      review: async (latestState) => {
        // One reading in a request at most, so two can't use up its time.
        // With questions still set aside it isn't the end: another turn follows once they are answered.
        if (between || project.trial || handed.aside.length) return null
        const found = await read('ending', latestState)
        if (found?.ok) counted = found.counted
        return found
      },
    })
  } catch (error) {
    if (!(error instanceof TurnFailed)) throw error
    console.error('[interview]', error.message)
    await spend(deps, project.id, error.costUsd)
    throw await whyItFailed(deps, here, handed, error)
  }
  await spend(deps, project.id, turn.costUsd)
  await storeTurn(deps, here, handed, reply, { ...turn, added: [message, ...turn.added.slice(1)] }, counted)
}

const cameBackTo = ({ unread }: Here, { lateFiles }: Handed) =>
  unread.map((e) => ({
    question: e.question,
    answer: e.answer!,
    files: lateFiles.filter((f) => f.number === e.number).map((f) => f.name),
  }))

/** The answer, for the session that asked. It holds references to files, not the files. */
function replyMessage(here: Loaded, handed: Handed, { pending }: Reply): ModelMessage {
  const { said, files, lateFiles } = handed
  return {
    role: 'user',
    content: [
      ...pending.results,
      { type: 'tool_result', tool_use_id: pending.askId, content: said?.answer ?? SET_ASIDE },
      ...files.map((f) => fileRef(f.id)),
      ...(here.unread.length ? [{ type: 'text' as const, text: wentBack(cameBackTo(here, handed)) }] : []),
      ...lateFiles.map((f) => fileRef(f.id)),
      ...(here.project.trial ? [questionsLeft(TRIAL_QUESTIONS - (here.asked?.number ?? 0))] : []),
    ],
  }
}

/** The brief a new session opens with. */
async function openingMessage(deps: Deps, here: Loaded, handed: Handed, state: State): Promise<ModelMessage> {
  const { project, row, context, session: previous, asked } = here
  const { said, current, files, lateFiles, aside, taken } = handed
  const recent = await deps.db
    .select({ question: exchange.question, answer: exchange.answer })
    .from(exchange)
    .where(and(eq(exchange.projectId, project.id), isNotNull(exchange.answer)))
    .orderBy(desc(exchange.number))
    .limit(RECENT)
  // The first session after the owner reopened it starts from the document the client checked.
  const again = row.reopenedAt && (!previous || previous.startedAt < row.reopenedAt)
  const brief = briefFor({
    previous: again ? await latestDocument(deps.db, project.id) : undefined,
    session: (previous?.number ?? 0) + 1,
    ownerName: project.ownerName,
    about: context.about,
    notes: context.notes,
    app: context.app,
    state,
    recent: recent.reverse().map((e) => ({ question: e.question, answer: e.answer! })),
    justAnswered: current && { question: current.question, answer: current.answer },
    setAside: aside,
    justSetAside: said?.answer === null,
    cameBackTo: cameBackTo(here, handed),
    wrappingUp: row.ending !== '',
    askNext: taken.map((t) => t.ref),
    questionsLeft: project.trial ? TRIAL_QUESTIONS - (asked?.number ?? 0) : undefined,
  })
  return {
    role: 'user',
    content: [{ type: 'text', text: brief }, ...[...files, ...lateFiles].map((f) => fileRef(f.id))],
  }
}

/** What to tell the client about a turn that failed. A late answer that may be to blame is given back first. */
async function whyItFailed(deps: Deps, here: Loaded, { files, lateFiles }: Handed, error: TurnFailed) {
  // It may be one of the late answers that can't be taken in, and it would go along with every turn from now on.
  // Only a file can be unreadable, and one with this answer comes first. One left open has nothing of theirs.
  const suspect = (e: Exchange) =>
    error.reason === 'unreadable'
      ? lateFiles.some((f) => f.number === e.number && (error.fileId ? f.id === error.fileId : !files.length))
      : Boolean(e.draft || e.choice)
  const theirs = here.unread.filter(suspect)
  if (error.reason !== 'broken' && theirs.length) {
    await giveBack(deps, here.project.id, theirs)
    return refuse(
      'We couldn’t read something you sent for a question you’d set aside, so it’s set aside again. Try this once more.',
    )
  }
  if (error.reason === 'refused') {
    return new TRPCError({
      code: 'BAD_REQUEST',
      message: 'The interviewer couldn’t respond to that. Try putting it another way.',
      cause: error,
    })
  }
  return new TRPCError({
    code: 'INTERNAL_SERVER_ERROR',
    message: files.length
      ? 'Try again. If it keeps happening, take the file off.'
      : 'Check your connection and try again.',
    cause: error,
  })
}

/**
 * Stores a turn, all of it or nothing. Cut off before this, the question is
 * still on screen with what they typed. After it, the next question is, or the
 * interview has ended.
 */
async function storeTurn(
  deps: Deps & { model: Model },
  here: Loaded,
  { said, aside, taken }: Handed,
  reply: Reply | undefined,
  turn: Turn,
  counted?: Counted,
) {
  const { project, row, session: previous, asked, unread } = here
  const { state, ask, stopped } = turn
  const sessionId = reply?.session.id ?? randomUUID()
  const number = (asked?.number ?? 0) + 1
  const session = { pending: turn.pending && { ...turn.pending, number }, lastActivityAt: new Date() }
  const messages = turn.added.map((payload, i) => ({ sessionId, seq: (reply?.history.length ?? 0) + i, payload }))

  const onRecord = [...taken]
  if (stopped && !aside.length) {
    // They are done with new questions too, so any the owner has just added stay on record as open.
    const late = (await untaken(deps, project.id)).filter((q) => !taken.some((t) => t.id === q.id))
    onRecord.push(...takeIn(state, here, late))
    leaveFollowUpsOpen(state)
  }

  await together(deps.db, (tx) => [
    reply
      ? tx
          .update(interviewSession)
          .set({ ...session, answers: sql`${interviewSession.answers} + 1` })
          .where(eq(interviewSession.id, sessionId))
      : tx.insert(interviewSession).values({
          ...session,
          id: sessionId,
          projectId: project.id,
          number: (previous?.number ?? 0) + 1,
          version: versionFor(deps.model, here),
        }),
    tx.insert(interviewMessage).values(messages),
    ...stateWrites(tx, project.id, state),
    ...takenIn(tx, onRecord),
    ...(unread.length ? [heard(tx, project.id, unread)] : []),
    ...(asked && said
      ? [tx.update(exchange).set(settled(said.answer)).where(theQuestion(project.id, asked.number))]
      : []),
    ...(counted ? [setInterview(tx, project.id, counted)] : []),
    ...(ask
      ? [
          ...(row.ending ? [setInterview(tx, project.id, { ending: '', closing: '' })] : []),
          tx.insert(exchange).values({ ...ask, projectId: project.id, number, sessionId }),
        ]
      : closes(tx, project.id, turn, aside)),
  ])
}

const setInterview = (tx: Db, projectId: string, set: Partial<Row>, when?: SQL) =>
  tx
    .update(interview)
    .set(set)
    .where(and(eq(interview.projectId, projectId), when))

/** What becomes of the interview when the interviewer has no more to ask. */
function closes(tx: Db, projectId: string, { closing, stopped }: Turn, aside: Exchange[]): Write[] {
  // Questions the client set aside come back first.
  if (aside.length) return [setInterview(tx, projectId, { ending: stopped ? 'stopped' : 'covered', closing: closing! })]
  if (stopped) return [setInterview(tx, projectId, { status: 'finished', ending: '', closing: closing! })]
  // It doesn't end if the owner added a question while this turn ran. Then it stays open, and the client's next
  // visit opens a session that asks it.
  const unseen = tx
    .select({ id: ownerQuestion.id })
    .from(ownerQuestion)
    .where(and(eq(ownerQuestion.projectId, projectId), eq(ownerQuestion.itemRef, '')))
  return [
    setInterview(tx, projectId, { ending: '', closing: '' }),
    setInterview(tx, projectId, { status: 'finished', closing: closing! }, notExists(unseen)),
  ]
}

/** Marks late answers as read by the interviewer. */
const heard = (tx: Db, projectId: string, late: Exchange[]) =>
  tx.update(exchange).set({ late: '', draft: '', choice: '' }).where(theQuestions(projectId, late))

/** What becomes of the question on screen. Set aside, it keeps what was typed, picked and attached. */
export const settled = (answer: string | null) =>
  answer === null ? { setAsideAt: new Date() } : { answer, draft: '', choice: '', answeredAt: new Date() }

/** Puts late answers back among the questions set aside, as they were. */
const giveBack = (deps: Deps, projectId: string, late: Exchange[]) =>
  together(deps.db, (tx) => [
    tx
      .update(exchange)
      .set({ answer: null, answeredAt: null, setAsideAt: new Date(), late: 'returned' })
      .where(theQuestions(projectId, late)),
    // The reviewer may have read them already. What replaces them is new to it.
    tx
      .update(interview)
      .set({ reviewedAnswers: sql`greatest(${interview.reviewedAnswers} - ${late.length}::int, 0)` })
      .where(eq(interview.projectId, projectId)),
  ])

/**
 * Call it once a question set aside is settled. If that was the last, and there
 * is nothing else to ask, the interviewer reads the answers and ends it, or
 * asks what they leave unclear. It just ends when the client asked to stop,
 * when there is no money for another turn, and in a trial, where the summary is
 * written from the answers.
 */
export async function wrapUp(deps: Deps & { model: Model }, project: Project, row: Row, spent: boolean, retry = false) {
  const here = { project, row, ...(await latest(deps, project.id)) }
  const trial = Boolean(project.trial)
  if (here.waiting.length || !(row.ending || (trial && spent))) return
  if (row.ending === 'covered' && !trial && !spent) {
    try {
      return await takeTurn(deps, await load(deps, here))
    } catch (error) {
      // Nothing is left to change and send again, so it might never get past this. The answers are all there without it.
      const { cause } = error as TRPCError
      if (!(cause instanceof TurnFailed) || (cause.reason === 'broken' && !retry)) throw error
    }
  }
  await end(deps, here, row.closing || CLOSING)
}

/** Ends the interview without a model call. Whatever wasn't settled stays on record as open. */
export async function end(deps: Deps, here: Here, closing: string) {
  const loaded = await load(deps, here)
  const { project, waiting, state } = loaded
  const taken = takeIn(state, loaded, await untaken(deps, project.id))
  leaveFollowUpsOpen(state)
  for (const t of state.topics) if (t.status === 'todo' || t.status === 'active') t.status = 'open'
  recordAsOpen(state, waiting)
  await together(deps.db, (tx) => [
    ...stateWrites(tx, project.id, state),
    ...takenIn(tx, taken),
    ...(waiting.length ? leftOpen(tx, project.id, waiting) : []),
    // The document is written from every answer, and another round starts from that. A trial has none, so if it goes
    // on as a project, the interviewer still has to hear of these.
    ...(project.trial
      ? []
      : [
          tx
            .update(exchange)
            .set({ late: '', draft: '', choice: '' })
            .where(and(eq(exchange.projectId, project.id), eq(exchange.late, 'unread'))),
        ]),
    setInterview(tx, project.id, { status: 'finished', ending: '', closing }),
  ])
}

/** Settles a question set aside that the client can't answer. */
export async function leaveQuestionOpen(deps: Deps, here: Here, question: Exchange) {
  const { project, state } = await load(deps, here)
  recordAsOpen(state, [question])
  await together(deps.db, (tx) => [...stateWrites(tx, project.id, state), ...leftOpen(tx, project.id, [question])])
}

/** What was typed or attached for a question left open was never sent, so it is deleted. */
const leftOpen = (tx: Db, projectId: string, questions: Exchange[]): Write[] => [
  tx.delete(attachment).where(
    and(
      eq(attachment.projectId, projectId),
      inArray(
        attachment.exchangeNumber,
        questions.map((q) => q.number),
      ),
    ),
  ),
  tx
    .update(exchange)
    .set({ answer: LEFT_OPEN, draft: '', choice: '', answeredAt: new Date(), late: 'unread' })
    .where(theQuestions(projectId, questions)),
]
