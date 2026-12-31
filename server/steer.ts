import { TRPCError } from '@trpc/server'
import { and, asc, desc, eq, isNotNull } from 'drizzle-orm'
import type { z } from 'zod'
import { progress, startingTopics, type Item, type Topic } from './agent/state.js'
import { unseal } from './attachments.js'
import { schema } from './db/client.js'
import { LIMITS, type questionInput, type settleInput } from './inputs.js'
import { alone, interviewRow, loadState, saveState } from './interview-store.js'
import { agentContext, ownProject, type Deps } from './projects.js'

/** What the owner sees of an interview, and how they steer it. */

const { attachment, exchange, interviewItem, interviewSession, ownerAnswer, ownerQuestion } = schema

const refuse = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message })

/** What was asked and answered, oldest first. Unsent drafts never leave the client's side. */
function exchanges(deps: Deps, projectId: string) {
  return deps.db
    .select({
      sessionId: exchange.sessionId,
      number: exchange.number,
      topicRef: exchange.topicRef,
      question: exchange.question,
      answer: exchange.answer,
      setAsideAt: exchange.setAsideAt,
      askedAt: exchange.askedAt,
      answeredAt: exchange.answeredAt,
    })
    .from(exchange)
    .where(eq(exchange.projectId, projectId))
    .orderBy(asc(exchange.number))
}

async function load(deps: Deps, ownerId: string, projectId: string) {
  const project = await ownProject(deps.db, ownerId, projectId)
  const row = await interviewRow(deps, projectId)
  const { topics: ownerTopics } = await agentContext(deps.db, projectId)
  const state = await loadState(deps, {
    id: project.id,
    name: project.name,
    kind: project.kind,
    clientName: project.clientName,
    ownerName: '',
  })
  // Before the start this is the list the interview will begin with.
  const stored: Topic[] = state.topics.length ? state.topics : startingTopics(ownerTopics, project.kind)
  const have = new Set(stored.map((t) => t.title))
  const added: Topic[] = ownerTopics
    .filter((title) => !have.has(title))
    .map((title, i) => ({ ref: `new${i + 1}`, title, status: 'todo', required: true }))
  return { project, row, ownerTopics, state, items: state.items, topics: [...stored, ...added] }
}

export async function ownerInterview(deps: Deps, ownerId: string, projectId: string) {
  const { row, ownerTopics, items, topics } = await load(deps, ownerId, projectId)
  const asked = await exchanges(deps, projectId)
  const answered = asked.filter((e) => e.answer !== null)
  const stage = !row || !asked.length ? ('none' as const) : row.status
  const last = asked.at(-1)
  const current = stage === 'open' && last?.answer === null && !last.setAsideAt ? last.topicRef : ''
  const { done, total } = progress(topics, current)

  const open = items.filter((i) => !i.closed)
  const titles = new Map(topics.map((t) => [t.ref, t.title]))
  const record = ({ ref, kind, text, priority }: Item) => ({ ref, kind, text, priority })
  const questions = await deps.db
    .select()
    .from(ownerQuestion)
    .where(eq(ownerQuestion.projectId, projectId))
    .orderBy(asc(ownerQuestion.createdAt), asc(ownerQuestion.id))
  const unasked = new Set(open.filter((i) => i.kind === 'follow_up').map((i) => i.ref))

  return {
    stage,
    answered: answered.length,
    sessions: new Set(answered.map((e) => e.sessionId)).size,
    lastAnsweredAt: answered.reduce<Date | null>(
      (latest, e) => (e.answeredAt && (!latest || e.answeredAt > latest) ? e.answeredAt : latest),
      null,
    ),
    done,
    total,
    currentRef: current,
    topics: topics.map((t) => ({
      ref: t.ref,
      title: t.title,
      status: t.status,
      yours: ownerTopics.includes(t.title),
      records: open.filter((i) => i.topicRef === t.ref && i.kind !== 'follow_up').map(record),
    })),
    // What disagrees comes first: it's the likeliest to need the owner.
    toSortOut: [...open.filter((i) => i.kind === 'conflict'), ...open.filter((i) => i.kind === 'question')].map(
      (i) => ({
        ...record(i),
        topic: titles.get(i.topicRef) ?? '',
      }),
    ),
    waiting: questions
      .filter((q) => !q.itemRef || unasked.has(q.itemRef))
      .map(({ id, text, topic }) => ({ id, text, topic })),
  }
}

export async function addQuestion(
  deps: Deps,
  ownerId: string,
  projectId: string,
  input: z.infer<typeof questionInput>,
) {
  const { waiting } = await ownerInterview(deps, ownerId, projectId)
  if (waiting.length >= LIMITS.questions) {
    throw refuse(`${LIMITS.questions} questions are already waiting. Remove one first.`)
  }
  // No lock: the interview only takes it in when it next opens a session.
  await deps.db.insert(ownerQuestion).values({ projectId, ...input })
  return ownerInterview(deps, ownerId, projectId)
}

/** Takes a question back, along with the follow-up it may already have become. */
export async function removeQuestion(deps: Deps, ownerId: string, projectId: string, questionId: string) {
  await ownProject(deps.db, ownerId, projectId)
  const theirs = and(eq(ownerQuestion.id, questionId), eq(ownerQuestion.projectId, projectId))
  const remove = async () => {
    const [removed] = await deps.db.delete(ownerQuestion).where(theirs).returning()
    if (!removed?.itemRef) return
    await deps.db
      .update(interviewItem)
      .set({ closed: true })
      .where(
        and(
          eq(interviewItem.projectId, projectId),
          eq(interviewItem.ref, removed.itemRef),
          eq(interviewItem.kind, 'follow_up'),
        ),
      )
  }
  // A turn in progress would save the follow-up as open again, so wait for the lock once there is one.
  if (await interviewRow(deps, projectId)) {
    await alone(deps, projectId, remove).catch((error: unknown) => {
      if (error instanceof TRPCError && error.code === 'CONFLICT') {
        throw new TRPCError({ code: 'CONFLICT', message: 'The interview is mid-step. Try again in a moment.' })
      }
      throw error
    })
  } else {
    await remove()
  }
  return ownerInterview(deps, ownerId, projectId)
}

const settled = () => refuse('That one is already settled.')

/**
 * The owner's own answer to an open question or a disagreement. It closes the
 * record and keeps the answer beside it, where the interviewer and the writer read.
 */
export async function answerOpen(
  deps: Deps,
  ownerId: string,
  projectId: string,
  ref: string,
  { text }: z.infer<typeof settleInput>,
) {
  await ownProject(deps.db, ownerId, projectId)
  if (!(await interviewRow(deps, projectId))) throw settled()
  // A turn in progress would save the record as open again, so wait for the lock.
  await alone(deps, projectId, async () => {
    const { project, state } = await load(deps, ownerId, projectId)
    const found = state.items.find(
      (i) => i.ref === ref && !i.closed && (i.kind === 'conflict' || i.kind === 'question'),
    )
    if (!found) throw settled()
    const [owner] = await deps.db
      .select({ name: schema.user.name })
      .from(schema.user)
      .where(eq(schema.user.id, ownerId))
    found.closed = true
    // Past the record limit too: dropped, the answer would be lost.
    state.items.push({
      ref: `a${state.items.length + 1}`,
      topicRef: found.topicRef,
      kind: 'answer',
      text: `${found.text} Settled by ${owner?.name || 'the owner'}: ${text}`,
      priority: '',
      closed: false,
    })
    await saveState(deps, project.id, state)
    await deps.db.insert(ownerAnswer).values({ projectId, itemRef: ref, text })
  }).catch((error: unknown) => {
    if (error instanceof TRPCError && error.code === 'CONFLICT') {
      throw new TRPCError({ code: 'CONFLICT', message: 'The interview is mid-step. Try again in a moment.' })
    }
    throw error
  })
  return ownerInterview(deps, ownerId, projectId)
}

/** The whole conversation, newest first, in the sessions it happened in. */
export async function ownerTranscript(deps: Deps, ownerId: string, projectId: string) {
  const { row, topics } = await load(deps, ownerId, projectId)
  const asked = await exchanges(deps, projectId)
  const files = await deps.db
    .select({ id: attachment.id, name: attachment.name, number: attachment.exchangeNumber })
    .from(attachment)
    // Checked here too: an answer can be given back, and a file added to it, after the questions were read.
    .innerJoin(
      exchange,
      and(eq(exchange.projectId, attachment.projectId), eq(exchange.number, attachment.exchangeNumber)),
    )
    .where(and(eq(attachment.projectId, projectId), isNotNull(exchange.answer)))
    .orderBy(asc(attachment.createdAt))
  const sessions = await deps.db
    .select({ id: interviewSession.id, startedAt: interviewSession.startedAt })
    .from(interviewSession)
    .where(eq(interviewSession.projectId, projectId))
    .orderBy(desc(interviewSession.number))
  const titles = new Map(topics.map((t) => [t.ref, t.title]))
  // Of the unanswered ones, only what is on screen or set aside shows. The rest were replaced by another.
  const onScreen = row?.status === 'open' ? asked.at(-1)?.number : undefined
  const shown = asked.filter((e) => e.answer !== null || e.setAsideAt || e.number === onScreen).reverse()
  const groups = sessions
    .map((s) => ({
      startedAt: s.startedAt,
      exchanges: shown
        .filter((e) => e.sessionId === s.id)
        .map((e) => ({
          number: e.number,
          topic: titles.get(e.topicRef) ?? '',
          question: e.question,
          answer: e.answer,
          /** Waiting for the client to come back to it. What they have typed so far is theirs alone. */
          setAside: e.answer === null && Boolean(e.setAsideAt),
          // Files on a question still unanswered haven't been sent.
          files:
            e.answer === null ? [] : files.filter((f) => f.number === e.number).map(({ id, name }) => ({ id, name })),
        })),
    }))
    .filter((s) => s.exchanges.length)
  return {
    answered: shown.filter((e) => e.answer !== null).length,
    sessions: groups.map((s, i) => ({ number: groups.length - i, ...s })),
  }
}

/** A file the client sent with an answer. */
export async function ownerFile(deps: Deps, ownerId: string, projectId: string, fileId: string) {
  await ownProject(deps.db, ownerId, projectId)
  const [found] = await deps.db
    .select({ name: attachment.name, type: attachment.type, sealed: attachment.sealed })
    .from(attachment)
    .innerJoin(
      exchange,
      and(eq(exchange.projectId, attachment.projectId), eq(exchange.number, attachment.exchangeNumber)),
    )
    .where(and(eq(attachment.id, fileId), eq(attachment.projectId, projectId), isNotNull(exchange.answer)))
  if (!found) throw refuse('That file isn’t here.')
  const data = unseal(deps.env.BETTER_AUTH_SECRET, found.sealed).toString('base64')
  return { name: found.name, type: found.type, data }
}
