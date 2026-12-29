/** What carries from one session to the next, apart from the transcript. */

export type TopicStatus = 'todo' | 'active' | 'covered' | 'open' | 'skipped'
/** `skipped` holds why a topic was left out. */
export type ItemKind = 'answer' | 'question' | 'conflict' | 'requirement' | 'skipped'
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

export const isRequired = (title: string, ownerTopics: string[]) =>
  CORE_TOPICS.includes(title) || ownerTopics.includes(title)

export function startingTopics(ownerTopics: string[]): Topic[] {
  return [...ownerTopics, ...STANDARD_TOPICS].map((title, i) => ({
    ref: `t${i + 1}`,
    title,
    status: 'todo',
    required: isRequired(title, ownerTopics),
  }))
}

/**
 * How far along the client is. A topic counts once it's covered or left open,
 * and a skipped one isn't part of this project at all.
 */
export function progress(topics: Topic[], currentRef: string) {
  const inPlay = topics.filter((t) => t.status !== 'skipped')
  return {
    done: inPlay.filter((t) => t.status === 'covered' || t.status === 'open').length,
    total: inPlay.length,
    current: topics.find((t) => t.ref === currentRef)?.title ?? '',
  }
}
