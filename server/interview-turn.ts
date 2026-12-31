import { randomUUID } from 'node:crypto'
import { TRPCError } from '@trpc/server'
import { and, asc, desc, eq, inArray, isNotNull, notExists, sql, type WithSubquery } from 'drizzle-orm'
import type { Anthropic } from '@anthropic-ai/sdk'
import { runTurn, TurnFailed, versionOf, type Pending, type Turn } from './agent/engine.js'
import type { Model, ModelMessage } from './agent/model.js'
import { briefFor, CHANGES_SYSTEM, SET_ASIDE, SYSTEM, TRIAL_SYSTEM, wentBack } from './agent/prompt.js'
import { isDue, review, REVIEW_MS, type ReviewStage } from './agent/reviewer.js'
import { addFollowUps, leaveFollowUpsOpen, type State } from './agent/state.js'
import { contentBlock, unseal } from './attachments.js'
import { latestDocument } from './document-store.js'
import { schema } from './db/client.js'
import type { FileType } from './inputs.js'
import {
  budgetOf,
  filesFor,
  interviewRow,
  latest,
  LEFT_OPEN,
  loadState,
  refuse,
  saveState,
  sentFiles,
  spend,
  stateWrites,
  theQuestion,
  theQuestions,
  transcriptFor,
  waitingAside,
  type Exchange,
  type Project,
  type Row,
  type Session,
} from './interview-store.js'
import { agentContext, type Deps } from './projects.js'
import { TRIAL_QUESTIONS } from './trial-limits.js'

/** One turn of the interviewer: what it is sent, and what is stored of its reply. And how the interview ends. */

const { interview, interviewSession, interviewMessage, interviewItem, exchange, attachment, ownerQuestion } = schema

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
export type Said = { answer: string; files: { id: string }[] } | { answer: null; draft: string; choice: string }

/**
 * Takes one turn and stores it. With `reply` it goes on in the session that
 * asked the question; without, it opens a new one. Either way it hands over the
 * answers to questions set aside that the interviewer hasn't read yet.
 */
export async function takeTurn(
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
export const settled = (answer: string | null) =>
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
export async function wrapUp(deps: Deps & { model: Model }, project: Project, row: Row, spent: boolean, retry = false) {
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
export async function end(deps: Deps, project: Project, closing: string) {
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
export async function recordAsOpen(deps: Deps, project: Project, questions: Exchange[]) {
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
