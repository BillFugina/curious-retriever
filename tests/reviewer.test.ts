import { describe, expect, it } from 'vitest'
import { isDue, review, type ReviewInput } from '../server/agent/reviewer.js'
import { addFollowUps, ITEM_LIMIT, leaveFollowUpsOpen, startingTopics, type State } from '../server/agent/state.js'
import { call, reply, scripted } from './scripted.js'

const state = (): State => ({ clientName: 'Rosa', projectName: 'Bakery', topics: startingTopics([]), items: [] })
const input = (): ReviewInput => ({
  stage: 'ending',
  about: '',
  notes: [],
  state: state(),
  transcript: [{ question: 'How do orders arrive?', answer: 'By phone' }],
})
const followUp = (n: number) => ({ topic_ref: 't1', question: `Question ${n}?`, missing: '' })

describe('the reviewer', () => {
  it('returns follow-ups, most important first, and no more than six', async () => {
    const script = scripted()
    script.say(reply([call('queue_follow_ups', { follow_ups: Array.from({ length: 9 }, (_, i) => followUp(i)) })]))
    const result = await review(script.model, input())
    expect(result.ok).toBe(true)
    expect(result.followUps.map((f) => f.question)).toEqual([0, 1, 2, 3, 4, 5].map((i) => `Question ${i}?`))
    expect(result.costUsd).toBeGreaterThan(0)
  })

  it('tries again when the model answers in plain words or gets the call wrong', async () => {
    const script = scripted()
    script.say(
      reply([{ type: 'text', text: 'Looks fine.', citations: null }], 'end_turn'),
      reply([call('queue_follow_ups', { follow_ups: [] })]),
      reply([call('queue_follow_ups', {})]),
      reply([call('queue_follow_ups', { follow_ups: [followUp(1)] })]),
    )
    expect(await review(script.model, input())).toMatchObject({ ok: true, followUps: [] })
    expect((await review(script.model, input())).followUps).toHaveLength(1)
  })

  it('says it failed, without throwing', async () => {
    const script = scripted()
    script.say(new Error('overloaded'), reply([], 'refusal'))
    expect(await review(script.model, input())).toMatchObject({ ok: false, followUps: [] })
    expect(await review(script.model, input())).toMatchObject({ ok: false, followUps: [] })
  })

  it('gives up when its time runs out', async () => {
    const slow = {
      id: 'claude-opus-5-6',
      respond: ({ signal }: { signal?: AbortSignal }) =>
        new Promise<never>((_, reject) => {
          signal!.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    }
    expect(await review(slow, { ...input(), timeMs: 5 })).toMatchObject({ ok: false, followUps: [] })
  })

  it('reads three times at most, the last one only at the end', () => {
    expect(isDue('between', 0, 5)).toBe(false)
    expect(isDue('between', 1, 6)).toBe(true)
    expect(isDue('between', 2, 20)).toBe(false)
    expect(isDue('ending', 2, 1)).toBe(true)
    expect(isDue('ending', 3, 20)).toBe(false)
    expect(isDue('ending', 1, 0)).toBe(false)
  })

  it('queues what there is room for, and leaves it open if the interview ends', () => {
    const full = state()
    full.items = Array.from({ length: ITEM_LIMIT - 1 }, (_, i) => ({
      ref: `f${i + 1}`,
      topicRef: 't1',
      kind: 'answer',
      text: 'x',
      priority: '',
      closed: false,
    }))
    const queued = addFollowUps(full, [
      { topicRef: 't99', question: 'One?', missing: '' },
      { topicRef: 't1', question: 'Two?', missing: '' },
    ])
    expect(queued).toMatchObject([{ ref: `f${ITEM_LIMIT}`, topicRef: 't1', text: 'One?' }])

    const some = state()
    addFollowUps(some, [{ topicRef: 't2', question: 'One?', missing: 'numbers' }])
    leaveFollowUpsOpen(some)
    expect(some.items).toMatchObject([
      { ref: 'f1', kind: 'question', closed: false, topicRef: 't2', text: 'One? (Missing: numbers)' },
    ])

    // With the records full, the waiting one is still left open.
    leaveFollowUpsOpen(full)
    expect(full.items).toHaveLength(ITEM_LIMIT)
    expect(full.items.at(-1)).toMatchObject({ kind: 'question', closed: false, text: 'One?' })
  })
})
