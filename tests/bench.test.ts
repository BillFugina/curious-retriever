import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { doubled, parseStandIn, report, runBench } from '../bench/standin.js'
import { ask, call, reply, scripted } from './scripted.js'

const bakery = async () => parseStandIn(await readFile('bench/clients/bakery.md', 'utf8'))

const marks = Array.from({ length: 13 }, (_, i) => call('mark_topic', { topic_ref: `t${i + 1}`, status: 'covered' }))

describe('the test bench', () => {
  it('reads the invented stand-in', async () => {
    const standIn = await bakery()
    expect(standIn).toMatchObject({ name: 'Rosa', project: 'Bakery pre-orders', topics: ['Pickup times'] })
    expect(standIn.hidden).toHaveLength(5)
    expect(standIn.persona).toContain('paper slip')
  })

  it('runs an interview to the end over two sessions', async () => {
    const standIn = await bakery()
    const script = scripted()
    script.say(
      reply([ask('How do orders arrive?')]),
      reply([ask('How many on a Saturday?')]),
      reply([ask('What goes wrong?')]),
      // The second session opens with a recap.
      reply([ask('What goes wrong most?', { recap: ['Orders come by phone'] })]),
      reply([...marks, call('finish_interview', { closing: 'Thanks, Rosa.' })]),
      // The reviewer reads it before it ends, and finds nothing more.
      reply([call('queue_follow_ups', { follow_ups: [] })]),
    )
    const answers = ['By phone', 'About 80', 'Slips fall off']
    const result = await runBench({
      interviewer: script.model,
      client: async () => ({ text: answers.shift()!, costUsd: 0 }),
      standIn,
      firstSession: 2,
      maxQuestions: 10,
      budgetUsd: 1,
    })
    expect(result).toMatchObject({ finished: true, sessions: 2, reviews: 1, closing: 'Thanks, Rosa.' })
    expect(result.transcript.map((e) => [e.session, e.answer])).toEqual([
      [1, 'By phone'],
      [1, 'About 80'],
      [2, 'Slips fall off'],
    ])
    expect(script.requests[3]!.messages).toHaveLength(1)
    expect(report(standIn, result, [true, false, false, false, false], '')).toContain('1 of 5')
  })

  it('has the client set questions aside, and go back to them at the end', async () => {
    const standIn = await bakery()
    const script = scripted()
    script.say(
      reply([ask('How do orders arrive?')]),
      reply([ask('How many on a Saturday?')]),
      reply([ask('What goes wrong?')]),
      // The second session is told what is waiting.
      reply([ask('What goes wrong most?')]),
      reply([...marks, call('finish_interview', { closing: 'Thanks, Rosa.' })]),
      // Both come back, and only then is it over, so that is when the reviewer reads it.
      reply([call('finish_interview', { closing: 'Thanks again, Rosa.' })]),
      reply([call('queue_follow_ups', { follow_ups: [] })]),
    )
    const heard: string[] = []
    const result = await runBench({
      interviewer: script.model,
      client: async ({ question }) => {
        heard.push(question)
        return { text: `About ${question}`, costUsd: 0 }
      },
      standIn,
      firstSession: 2,
      setAside: [1, 3],
      maxQuestions: 10,
      budgetUsd: 1,
    })
    expect(result).toMatchObject({ finished: true, sessions: 3, reviews: 1, closing: 'Thanks again, Rosa.' })
    expect(heard).toEqual(['How many on a Saturday?', 'How do orders arrive?', 'What goes wrong most?'])
    expect(result.transcript.map((e) => [e.number, Boolean(e.cameBack)])).toEqual([
      [1, true],
      [2, false],
      [3, true],
    ])
    const told = script.requests.map((r) => JSON.stringify(r.messages))
    expect(told[1]).toContain('set this question aside')
    expect(told.find((t) => t.includes('set_aside'))).toContain('How do orders arrive?')
    const brief = script.requests.at(-2)!.messages.at(-1)!.content as string
    expect(JSON.parse(brief.slice(0, brief.lastIndexOf('}') + 1)).came_back_to).toMatchObject([
      { question: 'How do orders arrive?', answer: 'About How do orders arrive?' },
      { question: 'What goes wrong most?', answer: 'About What goes wrong most?' },
    ])
    expect(report(standIn, result, null, '')).toContain('| Set aside, then answered at the end | 2 |')
  })

  it('stops at its budget', async () => {
    const script = scripted()
    script.say(reply([ask('How do orders arrive?')]))
    const result = await runBench({
      interviewer: script.model,
      client: async () => ({ text: 'x', costUsd: 0 }),
      standIn: await bakery(),
      firstSession: 8,
      maxQuestions: 10,
      budgetUsd: 0.001,
    })
    expect(result).toMatchObject({ finished: false, stopped: 'it reached the $0.001 budget' })
  })

  it.each([
    ['leaves them open when the client asks to stop', true],
    ['is reviewed only once they have come back', false],
  ])('%s', async (_, client_asked_to_stop) => {
    const script = scripted()
    script.say(
      reply([ask('How do orders arrive?')]),
      reply([ask('How many on a Saturday?')]),
      reply([ask('What goes wrong?')]),
      // The second session has nothing more to ask.
      reply([...marks, call('finish_interview', { closing: 'Thanks, Rosa.', client_asked_to_stop })]),
    )
    if (!client_asked_to_stop) {
      script.say(
        reply([call('finish_interview', { closing: 'Thanks, Rosa.' })]),
        reply([call('queue_follow_ups', { follow_ups: [] })]),
      )
    }
    const result = await runBench({
      interviewer: script.model,
      client: async () => ({ text: 'About 80', costUsd: 0 }),
      standIn: await bakery(),
      firstSession: 2,
      setAside: [1],
      maxQuestions: 10,
      budgetUsd: 1,
    })
    expect(result).toMatchObject({ finished: true, reviews: client_asked_to_stop ? 0 : 1 })
    expect(result.transcript).toHaveLength(client_asked_to_stop ? 1 : 2)
    expect(result.state.items).toMatchObject(
      client_asked_to_stop ? [{ kind: 'question', text: 'How do orders arrive?', closed: false }] : [],
    )
  })

  it('isn’t finished, and spends no more, when its budget goes before they come back', async () => {
    const script = scripted()
    script.say(
      reply([ask('How do orders arrive?')]),
      reply([...marks, call('finish_interview', { closing: 'Thanks, Rosa.' })]),
    )
    let heard = 0
    const result = await runBench({
      interviewer: script.model,
      client: async () => ({ text: `x${++heard}`, costUsd: 0 }),
      standIn: await bakery(),
      firstSession: 8,
      setAside: [1],
      maxQuestions: 10,
      // One call costs 0.006.
      budgetUsd: 0.01,
    })
    expect(result).toMatchObject({ finished: false, stopped: 'it reached the $0.01 budget' })
    expect(heard).toBe(0)
  })

  it('spots a question that asks two things', () => {
    expect(doubled('Who takes orders, and how do they write them down?')).toBe(true)
    expect(doubled('Do you sell bread and cakes?')).toBe(false)
  })
})
