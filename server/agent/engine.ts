import { createHash } from 'node:crypto'
import { z } from 'zod'
import { costOf } from './cost.js'
import type { Model, ModelMessage, ModelResponse, ToolResult } from './model.js'
import { SYSTEM, TOOLS } from './prompt.js'
import type { Reviewer } from './reviewer.js'
import {
  addFollowUps,
  ITEM_LIMIT,
  leaveFollowUpsOpen,
  TOPIC_LIMIT,
  waitingFollowUps,
  type Ask,
  type Item,
  type ItemKind,
  type State,
} from './state.js'

/**
 * One turn of the interviewer: everything between the client's answer and the
 * next question. It touches no database, so the app and the test bench run the
 * same code.
 */

export const MAX_STEPS = 6
/** No new step starts after this, so a turn ends inside the function's time limit. */
const TURN_DEADLINE_MS = 110_000

/** The results still owed to the model when the client next answers. */
export interface Pending {
  askId: string
  results: ToolResult[]
}

export interface Turn {
  /** The messages to add to the session's history, the client's first. */
  added: ModelMessage[]
  state: State
  ask: Ask | null
  closing: string | null
  /** True when it closed because the client asked to stop. */
  stopped: boolean
  pending: Pending | null
  costUsd: number
}

export class TurnFailed extends Error {
  constructor(
    /** `unreadable` when the request itself was turned down, as for a locked PDF: trying again won't help. */
    readonly reason: 'refused' | 'unreadable' | 'broken',
    readonly costUsd: number,
    detail: string,
    /** The attachment to blame, when it is known. */
    readonly fileId?: string,
  ) {
    super(`interviewer turn ${reason}: ${detail}`)
  }
}

/**
 * Stored with each session. Thinking can't be replayed to different
 * instructions or tools, and the owner's `context` is in the history, so a note
 * made private or changed must start a new one.
 */
export const versionOf = (model: Model, context: unknown = null, system = SYSTEM) =>
  createHash('sha256')
    .update(JSON.stringify([model.id, system, TOOLS, context]))
    .digest('hex')
    .slice(0, 16)

const line = (max: number) => z.string().trim().min(1).max(max)
const INPUTS = {
  record_answer: z.object({ topic_ref: z.string(), summary: line(4000) }),
  propose_requirement: z.object({
    topic_ref: z.string(),
    requirement: line(2000),
    priority: z.enum(['must', 'should', 'could']),
  }),
  add_open_question: z.object({ topic_ref: z.string(), question: line(2000) }),
  flag_conflict: z.object({ topic_ref: z.string(), description: line(2000) }),
  close_item: z.object({ item_ref: z.string() }),
  mark_topic: z.object({ topic_ref: z.string(), status: z.enum(['active', 'covered', 'open']) }),
  skip_topic: z.object({ topic_ref: z.string(), reason: line(500) }),
  add_topic: z.object({ title: line(200) }),
  set_names: z.object({ client_name: z.string().trim().max(120), project_name: z.string().trim().max(120) }),
  ask: z.object({
    recap: z.array(line(400)).max(6),
    question: line(600),
    why: z.string().trim().max(400),
    choices: z.array(line(200)).max(6),
    topic_ref: z.string(),
  }),
  finish_interview: z.object({ closing: line(1500), client_asked_to_stop: z.boolean().default(false) }),
}
type ToolName = keyof typeof INPUTS

class Refusal extends Error {}

/** Applies one record-keeping call to the state, or says why it can't. */
function record(state: State, name: Exclude<ToolName, 'ask' | 'finish_interview'>, raw: unknown): string {
  const topic = (ref: string) => {
    const found = state.topics.find((t) => t.ref === ref)
    if (!found) throw new Refusal(`There is no topic ${ref}.`)
    return found
  }
  const add = (kind: ItemKind, topicRef: string, text: string, priority: Item['priority'] = '') => {
    topic(topicRef)
    if (state.items.length >= ITEM_LIMIT) throw new Refusal('This project has no room for more records.')
    const ref = `f${state.items.length + 1}`
    state.items.push({ ref, topicRef, kind, text, priority, closed: false })
    return `Saved as ${ref}.`
  }
  switch (name) {
    case 'record_answer': {
      const input = INPUTS.record_answer.parse(raw)
      return add('answer', input.topic_ref, input.summary)
    }
    case 'propose_requirement': {
      const input = INPUTS.propose_requirement.parse(raw)
      return add('requirement', input.topic_ref, input.requirement, input.priority)
    }
    case 'add_open_question': {
      const input = INPUTS.add_open_question.parse(raw)
      return add('question', input.topic_ref, input.question)
    }
    case 'flag_conflict': {
      const input = INPUTS.flag_conflict.parse(raw)
      return add('conflict', input.topic_ref, input.description)
    }
    case 'close_item': {
      const { item_ref } = INPUTS.close_item.parse(raw)
      const item = state.items.find((i) => i.ref === item_ref)
      if (!item) throw new Refusal(`There is no item ${item_ref}.`)
      item.closed = true
      return 'Closed.'
    }
    case 'mark_topic': {
      const input = INPUTS.mark_topic.parse(raw)
      const marked = topic(input.topic_ref)
      if (marked.status === 'skipped') {
        for (const i of state.items) if (i.kind === 'skipped' && i.topicRef === marked.ref) i.closed = true
      }
      marked.status = input.status
      return 'Marked.'
    }
    case 'skip_topic': {
      const input = INPUTS.skip_topic.parse(raw)
      const skipped = topic(input.topic_ref)
      if (skipped.required) throw new Refusal('That topic is required, so it has to be covered or left open.')
      if (skipped.status === 'skipped') return 'Already skipped.'
      add('skipped', skipped.ref, input.reason)
      skipped.status = 'skipped'
      return 'Skipped.'
    }
    case 'add_topic': {
      const { title } = INPUTS.add_topic.parse(raw)
      if (state.topics.length >= TOPIC_LIMIT) throw new Refusal('The topic list is full.')
      const ref = `t${state.topics.length + 1}`
      state.topics.push({ ref, title, status: 'todo', required: false })
      return `Added as ${ref}.`
    }
    case 'set_names': {
      const input = INPUTS.set_names.parse(raw)
      // Only fills blanks: a name the owner gave stays.
      state.clientName ||= input.client_name
      state.projectName ||= input.project_name
      return 'Saved.'
    }
  }
}

const isTool = (name: string): name is ToolName => Object.hasOwn(INPUTS, name)

export async function runTurn(
  model: Model,
  {
    history,
    message,
    state: before,
    review,
    until,
    system = SYSTEM,
  }: {
    history: ModelMessage[]
    message: ModelMessage
    state: State
    /** Reads the interview before it ends, and can send the interviewer back to ask more. */
    review?: Reviewer
    /** When every model call must be over, so there is time left to store the turn. */
    until?: number
    /** The standing instructions. A trial has its own. */
    system?: string
  },
): Promise<Turn> {
  const state = structuredClone(before)
  const added: ModelMessage[] = [message]
  let deadline = Date.now() + TURN_DEADLINE_MS
  let costUsd = 0
  let reviewed = false

  for (let step = 0; step < MAX_STEPS && Date.now() < deadline; step++) {
    let response: ModelResponse
    try {
      const signal = until === undefined ? undefined : AbortSignal.timeout(Math.max(0, until - Date.now()))
      response = await model.respond({ system, tools: TOOLS, messages: [...history, ...added], signal })
    } catch (error) {
      const { status } = error as { status?: unknown }
      const reason = status === 400 || status === 413 ? 'unreadable' : 'broken'
      throw new TurnFailed(reason, costUsd, error instanceof Error ? error.message : String(error))
    }
    costUsd += costOf(response)
    const stop = response.stop_reason
    if (stop === 'refusal') throw new TurnFailed('refused', costUsd, 'the model declined')
    // Any other early stop can leave half a tool call, which must not run.
    if (stop !== 'tool_use' && stop !== 'end_turn') throw new TurnFailed('broken', costUsd, `stopped: ${stop}`)

    added.push({ role: 'assistant', content: response.content })
    const calls = response.content.filter((b) => b.type === 'tool_use')
    if (!calls.length) {
      added.push({ role: 'user', content: 'End your turn by calling ask or finish_interview.' })
      continue
    }

    const results: ToolResult[] = []
    let ask: (Ask & { id: string }) | null = null
    let closing: { id: string; text: string; stopped: boolean } | null = null
    const failed = (id: string, why: string) =>
      results.push({ type: 'tool_result', tool_use_id: id, content: why, is_error: true })

    // Records first, so finishing sees every topic marked in the same response.
    const ends = (name: string) => name === 'ask' || name === 'finish_interview'
    for (const call of [...calls].sort((a, b) => Number(ends(a.name)) - Number(ends(b.name)))) {
      try {
        if (!isTool(call.name)) throw new Refusal(`There is no tool called ${call.name}.`)
        if (call.name === 'ask') {
          if (ask || closing) throw new Refusal('Only one question at a time.')
          const { topic_ref, ...input } = INPUTS.ask.parse(call.input)
          ask = { id: call.id, topicRef: topic_ref, ...input }
        } else if (call.name === 'finish_interview') {
          const untouched = state.topics.filter((t) => t.status === 'todo' || t.status === 'active')
          if (untouched.length) {
            const list = untouched.map((t) => t.ref).join(', ')
            throw new Refusal(`Not yet: ${list} are not covered or open. Ask about them, or mark them open.`)
          }
          const { closing: text, client_asked_to_stop: stopped } = INPUTS.finish_interview.parse(call.input)
          const waiting = waitingFollowUps(state).map((i) => i.ref)
          if (waiting.length && !stopped) {
            const list = waiting.join(', ')
            throw new Refusal(
              `Not yet: ${list} are follow-ups still to ask. Ask them, or close any already answered or set aside.`,
            )
          }
          closing = { id: call.id, text, stopped }
        } else {
          results.push({ type: 'tool_result', tool_use_id: call.id, content: record(state, call.name, call.input) })
        }
      } catch (error) {
        if (error instanceof Refusal) failed(call.id, error.message)
        else if (error instanceof z.ZodError) failed(call.id, z.prettifyError(error))
        else throw error
      }
    }

    // The reviewer reads the interview before it ends, unless the client asked to stop.
    if (closing && !closing.stopped && review && !reviewed) {
      reviewed = true
      const started = Date.now()
      const found = await review(structuredClone(state))
      // The reviewer's time isn't the interviewer's.
      deadline += Date.now() - started
      costUsd += found?.costUsd ?? 0
      const queued = addFollowUps(state, found?.followUps ?? [])
      if (queued.length) {
        const list = queued.map((i) => `${i.ref} (topic ${i.topicRef}): ${i.text}`).join('\n')
        failed(
          closing.id,
          `Not yet. A second reader found gaps:\n${list}\nAsk about them one at a time. In your next recap, tell the client there are a few last things to check.`,
        )
        closing = null
      }
    }

    if (closing) {
      if (closing.stopped) leaveFollowUpsOpen(state)
      if (ask) failed(ask.id, 'The interview is finished, so this was not shown.')
      return { added, state, ask: null, closing: closing.text, stopped: closing.stopped, pending: null, costUsd }
    }
    if (ask) {
      const { id, ...shown } = ask
      return { added, state, ask: shown, closing: null, stopped: false, pending: { askId: id, results }, costUsd }
    }
    added.push({ role: 'user', content: results })
  }
  throw new TurnFailed('broken', costUsd, 'no question after the allowed steps')
}
