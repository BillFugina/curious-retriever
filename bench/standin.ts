import { runTurn, TurnFailed, type Pending, type Turn } from '../server/agent/engine.js'
import type { Model, ModelMessage, ModelResponse } from '../server/agent/model.js'
import { briefFor, SET_ASIDE } from '../server/agent/prompt.js'
import { isDue, review, type ReviewStage } from '../server/agent/reviewer.js'
import { addFollowUps, startingTopics, type Ask, type State } from '../server/agent/state.js'

/**
 * Runs the interviewer against a stand-in client, without a database. It uses
 * the same turn and the same session brief as the app.
 */

export interface StandIn {
  name: string
  project: string
  about: string
  notes: string
  topics: string[]
  persona: string
  /** Facts the client only mentions when a question draws them out. */
  hidden: string[]
}

export function parseStandIn(markdown: string): StandIn {
  const sections = new Map<string, string>()
  const [head = '', ...rest] = markdown.split(/^## /m)
  for (const block of rest) {
    const [title = '', ...body] = block.split('\n')
    sections.set(title.trim().toLowerCase(), body.join('\n').trim())
  }
  const need = (title: string) => {
    const found = sections.get(title)
    if (!found) throw new Error(`The stand-in file needs a "## ${title}" section.`)
    return found
  }
  const bullets = (text: string) =>
    text
      .split('\n')
      .filter((l) => l.startsWith('- '))
      .map((l) => l.slice(2).trim())
  return {
    name: head.match(/^# Stand-in client:\s*(.+)$/m)?.[1]?.trim() ?? 'the client',
    project: need('project'),
    about: sections.get("owner's description") ?? '',
    notes: sections.get("owner's notes") ?? '',
    topics: bullets(sections.get("owner's topics") ?? ''),
    persona: need('what you know'),
    hidden: bullets(sections.get('only if asked') ?? ''),
  }
}

export interface Exchange {
  number: number
  session: number
  recap: string[]
  question: string
  why: string
  choices: string[]
  answer: string
  /** Set aside when it was asked, and answered once it came back. */
  cameBack?: boolean
}

/** Plays the client: reads the question on screen and returns what they'd type. */
export type Answerer = (ask: Ask, so_far: Exchange[]) => Promise<{ text: string; costUsd: number }>

export interface Result {
  transcript: Exchange[]
  state: State
  sessions: number
  /** How many times the reviewer read the interview. */
  reviews: number
  finished: boolean
  closing: string
  costUsd: number
  stopped: string
}

export interface Options {
  interviewer: Model
  client: Answerer
  standIn: StandIn
  /** Answers before the client saves and leaves, once. */
  firstSession: number
  /** Which questions the client sets aside at first, counting from one. */
  setAside?: number[]
  maxQuestions: number
  budgetUsd: number
  onExchange?: (exchange: Exchange) => void
}

export async function runBench(options: Options): Promise<Result> {
  const { interviewer, client, standIn } = options
  let state: State = {
    clientName: standIn.name,
    projectName: standIn.project,
    topics: startingTopics(standIn.topics),
    items: [],
  }
  const transcript: Exchange[] = []
  let history: ModelMessage[] = []
  let pending: Pending | null = null
  let ask: Ask | null = null
  let session = 0
  let costUsd = 0
  let closing = ''
  let clientStopped = false
  let stopped = 'the interviewer finished'
  let reviews = 0
  let reviewedAnswers = 0
  let asked = 0
  /** Waiting to come back, oldest first. */
  const waiting: (Omit<Exchange, 'answer'> & { topicRef: string })[] = []

  /** The reviewer, on the same rules as the app. */
  const readBack = async (stage: ReviewStage, latest: State) => {
    if (!isDue(stage, reviews, transcript.length - reviewedAnswers)) return null
    const found = await review(interviewer, {
      stage,
      about: standIn.about,
      notes,
      state: latest,
      transcript: transcript.map(({ question, answer }) => ({ question, answer })),
      setAside: waiting.map((q) => q.question),
    })
    if (found.ok) {
      reviews++
      reviewedAnswers = transcript.length
    }
    return found
  }
  const notes = standIn.notes ? [{ title: '', body: standIn.notes }] : []

  const apply = (turn: Turn) => {
    state = turn.state
    history = [...history, ...turn.added]
    pending = turn.pending
    ask = turn.ask
    closing = turn.closing ?? ''
    clientStopped = turn.stopped
    costUsd += turn.costUsd
  }

  /** With what they came back to, when that was all that was left. */
  const open = async (cameBackTo?: Exchange[]) => {
    session++
    history = []
    const found = cameBackTo ? null : await readBack('between', state)
    if (found) {
      costUsd += found.costUsd
      addFollowUps(state, found.followUps)
    }
    const message: ModelMessage = {
      role: 'user',
      content: briefFor({
        session,
        ownerName: 'Bill',
        about: standIn.about,
        notes,
        state,
        recent: transcript.slice(-6).map(({ question, answer }) => ({ question, answer })),
        setAside: waiting,
        cameBackTo: cameBackTo?.map(({ question, answer }) => ({ question, answer, files: [] })),
        wrappingUp: Boolean(cameBackTo),
      }),
    }
    const review = (latest: State) => (found || waiting.length ? Promise.resolve(null) : readBack('ending', latest))
    apply(await runTurn(interviewer, { history, message, state, review }))
  }

  const spent = () => {
    if (costUsd < options.budgetUsd) return false
    stopped = `it reached the $${options.budgetUsd} budget`
    return true
  }

  const hear = async (current: Ask, exchange: Omit<Exchange, 'answer'>) => {
    const said = await client(current, transcript)
    costUsd += said.costUsd
    const heard = { ...exchange, answer: said.text }
    transcript.push(heard)
    transcript.sort((a, b) => a.number - b.number)
    options.onExchange?.(heard)
    return heard
  }

  try {
    await open()
    while (ask) {
      if (asked >= options.maxQuestions) {
        stopped = `it reached ${options.maxQuestions} questions`
        break
      }
      if (spent()) break
      const current: Ask = ask
      const { topicRef, recap, question, why, choices } = current
      const exchange = { number: ++asked, session, recap, question, why, choices }
      const aside = options.setAside?.includes(asked)
      if (aside) waiting.push({ ...exchange, topicRef })
      const content = aside ? SET_ASIDE : (await hear(current, exchange)).answer

      const owed: Pending = pending!
      const message: ModelMessage = {
        role: 'user',
        content: [...owed.results, { type: 'tool_result', tool_use_id: owed.askId, content }],
      }
      // As in the app, it isn't the end while something is set aside.
      const review = (latest: State) => (waiting.length ? Promise.resolve(null) : readBack('ending', latest))
      apply(await runTurn(interviewer, { history, message, state, review }))
      if (ask && session === 1 && asked === options.firstSession) await open()
      if (ask || !waiting.length) continue
      // A client who asked to stop leaves them open.
      if (clientStopped) {
        for (const { topicRef, question } of waiting) {
          const ref = `f${state.items.length + 1}`
          state.items.push({ ref, topicRef, kind: 'question', text: question, priority: '', closed: false })
        }
        continue
      }
      // It isn't finished until these are gone through.
      closing = ''
      const cameBack: Exchange[] = []
      for (const { topicRef, ...earlier } of waiting.splice(0)) {
        if (spent()) break
        cameBack.push(await hear({ topicRef, ...earlier }, { ...earlier, cameBack: true }))
      }
      if (!spent()) await open(cameBack)
    }
  } catch (error) {
    stopped = error instanceof Error ? error.message : String(error)
    if (error instanceof TurnFailed) costUsd += error.costUsd
  }
  return { transcript, state, sessions: session, reviews, finished: closing !== '', closing, costUsd, stopped }
}

/** A question that asks two things is the interviewer's most common slip. */
export const doubled = (question: string) =>
  (question.match(/\?/g)?.length ?? 0) > 1 || /,? and (what|how|who|when|where|why|do|does|is|are)\b/i.test(question)

export function textOf(response: Pick<ModelResponse, 'content'>): string {
  return response.content
    .map((b) => (b.type === 'text' ? b.text : ''))
    .join('')
    .trim()
}

export function report(standIn: StandIn, result: Result, drawn: boolean[] | null, settings: string): string {
  const count = (status: string) => result.state.topics.filter((t) => t.status === status).length
  const items = (kind: string) => result.state.items.filter((i) => i.kind === kind && !i.closed)
  const two = result.transcript.filter((e) => doubled(e.question))
  const followUps = result.state.items.filter((i) => i.kind === 'follow_up')
  const list = (kind: string) =>
    items(kind)
      .map((i) => `- ${i.priority ? `(${i.priority}) ` : ''}${i.text}`)
      .join('\n') || '- none'
  return `# Test bench: ${standIn.name}, ${standIn.project}

${settings}

| Measure | Result |
| --- | --- |
| Finished | ${result.finished ? 'yes' : `no, ${result.stopped}`} |
| Sessions | ${result.sessions} |
| Questions answered | ${result.transcript.length} |
| Set aside, then answered at the end | ${result.transcript.filter((e) => e.cameBack).length} |
| Topics covered / left open / skipped / total | ${count('covered')} / ${count('open')} / ${count('skipped')} / ${result.state.topics.length} |
| Requirements / open questions / conflicts | ${items('requirement').length} / ${items('question').length} / ${items('conflict').length} |
| Reviewer passes / follow-ups queued | ${result.reviews} / ${followUps.length} |
| Questions that may ask two things | ${two.length} |
| Hidden facts drawn out | ${drawn ? `${drawn.filter(Boolean).length} of ${drawn.length}` : 'not judged'} |
| Cost | $${result.costUsd.toFixed(2)} |

## Hidden facts

${standIn.hidden.map((fact, i) => `- ${drawn ? (drawn[i] ? '✅' : '❌') : '·'} ${fact}`).join('\n') || '- none'}

## Requirements

${list('requirement')}

## Open questions

${list('question')}

## Follow-ups from the reviewer

${followUps.map((i) => `- ${i.text}`).join('\n') || '- none'}

## Skipped topics

${list('skipped')}

## Conflicts still open

${list('conflict')}

## Transcript

${result.transcript
  .map((e) => {
    const recap = e.recap.length ? `*Recap: ${e.recap.join(' · ')}*\n\n` : ''
    return `### ${e.number}. (session ${e.session}${e.cameBack ? ', set aside at first' : ''}) ${e.question}\n\n${recap}${e.answer}`
  })
  .join('\n\n')}

${result.closing ? `## Closing\n\n${result.closing}\n` : ''}`
}
