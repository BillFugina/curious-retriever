import type { ProjectKind } from '../app-summary.js'
import { TRIAL_QUESTIONS } from '../trial-limits.js'

/** What carries from one session to the next, apart from the transcript. */

export type TopicStatus = 'todo' | 'active' | 'covered' | 'open' | 'skipped'
/** `skipped` holds why a topic was left out. `follow_up` is a question the reviewer queued. */
export type ItemKind = 'answer' | 'question' | 'conflict' | 'requirement' | 'skipped' | 'follow_up'
export type Priority = '' | 'must' | 'should' | 'could'

export interface Topic {
  ref: string
  title: string
  status: TopicStatus
  /** The interviewer can't skip it: the owner asked for it, or every project needs it. */
  required: boolean
}

export interface Item {
  ref: string
  topicRef: string
  kind: ItemKind
  text: string
  priority: Priority
  /** An open question that got answered, a conflict that got settled, or something corrected. */
  closed: boolean
}

export interface State {
  clientName: string
  projectName: string
  topics: Topic[]
  items: Item[]
}

/** The one question the client sees next. */
export interface Ask {
  recap: string[]
  question: string
  why: string
  choices: string[]
  topicRef: string
}

export const ITEM_LIMIT = 600

/**
 * Room for every topic an owner may add (`LIMITS.topics` in inputs.ts) and the
 * standard ones, with some left for the interviewer's own.
 */
export const TOPIC_LIMIT = 160

/** A question the reviewer wants asked, and what is missing without it. */
export interface FollowUp {
  topicRef: string
  question: string
  missing: string
}

/** Queues follow-ups for the interviewer, and says which ones there was room for. */
export function addFollowUps(state: State, followUps: FollowUp[], limit = ITEM_LIMIT): Item[] {
  const added: Item[] = []
  for (const { topicRef, question, missing } of followUps) {
    if (state.items.length >= limit) break
    const topic = state.topics.find((t) => t.ref === topicRef) ?? state.topics[0]
    if (!topic) break
    const item: Item = {
      ref: `f${state.items.length + 1}`,
      topicRef: topic.ref,
      kind: 'follow_up',
      text: missing ? `${question} (Missing: ${missing})` : question,
      priority: '',
      closed: false,
    }
    state.items.push(item)
    added.push(item)
  }
  return added
}

export const waitingFollowUps = (state: State) => state.items.filter((i) => i.kind === 'follow_up' && !i.closed)

/**
 * For an interview that ends first: what was still to be asked stays on record as
 * open questions. In place, so none is lost when the records are full.
 */
export function leaveFollowUpsOpen(state: State) {
  for (const item of waitingFollowUps(state)) item.kind = 'question'
}

/** For questions nobody could answer. Past the record limit too: dropped, the owner would never hear of them. */
export function recordAsOpen(state: State, questions: { topicRef: string; question: string }[]) {
  for (const { topicRef, question } of questions) {
    const ref = `f${state.items.length + 1}`
    state.items.push({ ref, topicRef, kind: 'question', text: question, priority: '', closed: false })
  }
}

/** Every project covers these, whatever the owner adds. Together they're the quality bar. */
export const STANDARD_TOPICS = [
  'The problem today, with real numbers',
  'Goals, and what is out of scope',
  'Who will use it, and what each person must not see',
  'How the work is done today, and what goes wrong',
  'Where each piece of information is kept today',
  'The main things you enter, each with a real example',
  'What does not fit the usual pattern',
  'How things get corrected or removed',
  'What must be in the first version, and what can wait',
  'Privacy and security',
  'Other tools it should connect to, and who gets told what',
  'Stages of the rollout, and how you will know it works',
]

/** What no requirements document can do without, whatever the project. */
export const CORE_TOPICS = [
  'The problem today, with real numbers',
  'Who will use it, and what each person must not see',
  'What must be in the first version, and what can wait',
  'Privacy and security',
]

/** All an interview about changes to an existing app asks about. None can be skipped. */
export const CHANGE_TOPICS = ['What works, and should stay', 'What gets in the way', 'What’s missing']

export const isRequired = (title: string, ownerTopics: string[]) =>
  CORE_TOPICS.includes(title) || CHANGE_TOPICS.includes(title) || ownerTopics.includes(title)

export function startingTopics(ownerTopics: string[], kind: ProjectKind = 'new'): Topic[] {
  const standard = kind === 'changes' ? CHANGE_TOPICS : STANDARD_TOPICS
  return [...ownerTopics, ...standard].map((title, i) => ({
    ref: `t${i + 1}`,
    title,
    status: 'todo',
    required: isRequired(title, ownerTopics),
  }))
}

/** The stored topics as they stand for an owner who has asked for these, and which of them that brought back. */
export function topicsAsked(stored: Pick<Topic, 'ref' | 'title' | 'status'>[], ownerTopics: string[]) {
  const back = new Set<string>()
  const topics: Topic[] = stored.map(({ ref, title, status }) => {
    const required = isRequired(title, ownerTopics)
    // The owner can ask for a topic after it was skipped. Then it's back, and the reason no longer holds.
    if (!required || status !== 'skipped') return { ref, title, status, required }
    back.add(ref)
    return { ref, title, status: 'todo', required }
  })
  return { topics, back }
}

/**
 * The topics as the owner is shown them. Before the start, those the interview
 * will begin with. After it, any they have asked for since come last.
 */
export function topicsShown(topics: Topic[], ownerTopics: string[], kind: ProjectKind): Topic[] {
  const begun = topics.length ? topics : startingTopics(ownerTopics, kind)
  const have = new Set(begun.map((t) => t.title))
  const added: Topic[] = ownerTopics
    .filter((title) => !have.has(title))
    .map((title, i) => ({ ref: `new${i + 1}`, title, status: 'todo', required: true }))
  return [...begun, ...added]
}

/** How many topics are covered, and how many were left open. A skipped one isn't part of this project at all. */
export function coverage(topics: Topic[]) {
  const having = (status: TopicStatus) => topics.filter((t) => t.status === status).length
  return { covered: having('covered'), open: having('open'), total: topics.length - having('skipped') }
}

/** How far along the client is. A topic counts once it's covered or left open. */
export function progress(topics: Topic[], currentRef: string) {
  const { covered, open, total } = coverage(topics)
  return {
    done: covered + open,
    total,
    current: topics.find((t) => t.ref === currentRef)?.title ?? '',
  }
}

/**
 * What answering a question leads to, for the page to say while it waits. The
 * interviewer thinks of another `question`, or a trial's `summary` is written
 * up. Anything else takes a `moment`: the next question is there already, or
 * the interview ends as it stands.
 */
export type Next = 'question' | 'summary' | 'moment'

/** `back` is set once only the questions set aside are left, and `others` is how many of those come after this one. */
export function nextAfter(
  number: number,
  { trial, back, others }: { trial: boolean; back: '' | 'covered' | 'stopped'; others: number },
): Next {
  if (!back && (!trial || number < TRIAL_QUESTIONS)) return 'question'
  if (others) return 'moment'
  if (trial) return 'summary'
  // The interviewer reads what they came back to, and may have more to ask.
  return back === 'covered' ? 'question' : 'moment'
}
