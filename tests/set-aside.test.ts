import { asc, eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ensureAccounts } from '../server/accounts.js'
import { schema, type Db } from '../server/db/client.js'
import { parseEnv } from '../server/env.js'
import { appRouter } from '../server/router.js'
import { TRIAL_QUESTIONS } from '../server/trial-limits.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { ask, call, reply, scripted } from './scripted.js'

const url = process.env.DATABASE_URL
const OWNER = 'owner@example.com'
const BOB = 'bob@example.com'
const HOUR = 60 * 60 * 1000

// Needs Postgres, like the sign-in tests.
describe.skipIf(!url)('a question the client sets aside', () => {
  const pool = new pg.Pool({ connectionString: url })
  const db = drizzle({ client: pool, schema }) as unknown as Db
  const env = parseEnv({ DATABASE_URL: url, BETTER_AUTH_SECRET: 'x'.repeat(40), OWNER_EMAIL: OWNER })
  const email = { send: async () => {} }
  let script = scripted()

  const callerFor = async (address: string, over: Partial<typeof env> = {}) => {
    const [row] = await db.select().from(schema.user).where(eq(schema.user.email, address))
    const user: SessionUser = {
      id: row!.id,
      email: row!.email,
      role: row!.role,
      twoFactorEnabled: row!.role === 'owner',
      signedInAt: new Date(),
    }
    return createCallerFactory(appRouter)({
      user,
      deps: { db, env: { ...env, ...over }, email, model: script.model },
    })
  }

  /** At the first question, on orders. */
  const started = async () => {
    const owner = await callerFor(OWNER)
    const { id } = await owner.owner.createProject({ clientEmail: BOB, name: 'Bakery orders', clientName: 'Bob' })
    await owner.owner.invite({ id, fromName: 'Bill' })
    const bob = await callerFor(BOB)
    script.say(reply([ask('How do orders arrive?', { choices: ['By phone', 'By email'], why: 'To see the load.' })]))
    await bob.client.start({ id })
    return { id, owner, bob }
  }
  type Setup = Awaited<ReturnType<typeof started>>
  /** The same, as a trial of their own. */
  const trying = async () => {
    const setup = await started()
    await db.insert(schema.trial).values({ emailHash: 'x', projectId: setup.id })
    return setup
  }

  const says = (question: number, text: string, choice = '') => ({ question, text, choice, skipped: false })
  const aside = (question: number, text = '', choice = '') => ({ question, text, choice, skipped: true })
  /** With the files a page of today would show beside it. */
  const shown = async (answer: ReturnType<typeof says>) => {
    const files = await db.select().from(schema.attachment)
    return { ...answer, files: files.filter((f) => f.exchangeNumber === answer.question).map((f) => f.id) }
  }
  const csv = (name: string, words: string) => ({
    name,
    type: 'text/csv' as const,
    data: Buffer.from(words).toString('base64'),
  })
  const lastSent = () => JSON.stringify(script.requests.at(-1)!.messages)
  const allSent = () => JSON.stringify(script.requests)
  const exchanges = () => db.select().from(schema.exchange).orderBy(asc(schema.exchange.number))
  const items = () => db.select().from(schema.interviewItem).orderBy(asc(schema.interviewItem.position))
  const interview = async () => (await db.select().from(schema.interview))[0]!
  const sessions = () => db.select().from(schema.interviewSession)
  const marks = async (status = 'covered') =>
    (await db.select().from(schema.interviewTopic)).map((t) => call('mark_topic', { topic_ref: t.ref, status }))
  const done = (more: Record<string, unknown> = {}) => call('finish_interview', { closing: 'All done, Bob.', ...more })
  const nothingMore = () => reply([call('queue_follow_ups', { follow_ups: [] })])
  /** Sets the first question aside, then the interviewer finishes on the second. */
  const atTheEnd = async (setup: Setup, more: Record<string, unknown> = {}) => {
    script.say(reply([ask('Who answers the phone?')]))
    await setup.bob.client.answer({ id: setup.id, answer: aside(1, 'About forty', 'By phone') })
    script.say(reply([...(await marks()), done(more)]))
    return setup.bob.client.answer({ id: setup.id, answer: says(2, 'I do') })
  }

  beforeAll(async () => {
    await migrate(drizzle({ client: pool }), { migrationsFolder: 'drizzle' })
  })
  beforeEach(async () => {
    await db.execute(sql`truncate "user", verification, rate_limit, project, trial, trial_spend cascade`)
    await ensureAccounts(db, { OWNER_EMAIL: OWNER })
    script = scripted()
  })
  afterAll(() => pool.end())

  it('is kept exactly as it stood, and nothing of it reaches the model or the owner', async () => {
    const { id, bob, owner } = await started()
    await bob.client.attach({ id, question: 1, file: csv('slip.csv', 'flour,water') })
    script.say(reply([ask('Who answers the phone?')]))
    const next = await bob.client.answer({ id, answer: aside(1, 'About forty', 'By phone') })
    const kept = {
      number: 1,
      question: 'How do orders arrive?',
      why: 'To see the load.',
      choices: ['By phone', 'By email'],
      choice: 'By phone',
      draft: 'About forty',
      files: [{ name: 'slip.csv' }],
      returned: false,
    }
    expect(next).toMatchObject({ stage: 'question', number: 2, back: '', setAside: [kept] })
    // In a new visit too.
    expect(await (await callerFor(BOB)).client.interview({ id })).toMatchObject({ number: 2, setAside: [kept] })

    expect(lastSent()).toContain('they set this question aside')
    // The option is in the question the interviewer asked, but not that it was picked.
    for (const word of ['About forty', 'slip.csv', 'flour']) expect(allSent()).not.toContain(word)
    const heard = script.requests.at(-1)!.messages.filter((m) => m.role === 'user')
    expect(JSON.stringify(heard)).not.toContain('By phone')
    expect((await exchanges())[0]).toMatchObject({ answer: null, answeredAt: null })

    const transcript = await owner.owner.transcript({ id })
    expect(transcript.answered).toBe(0)
    expect(transcript.sessions[0]!.exchanges).toMatchObject([
      { number: 2, answer: null, setAside: false },
      { number: 1, question: 'How do orders arrive?', answer: null, setAside: true, files: [] },
    ])
    const seen = JSON.stringify([transcript, await owner.owner.interview({ id }), await owner.owner.document({ id })])
    for (const word of ['About forty', 'By phone', 'slip.csv']) expect(seen).not.toContain(word)
    const [file] = await db.select().from(schema.attachment)
    await expect(owner.owner.file({ id, fileId: file!.id })).rejects.toThrow('isn’t here')
  })

  it('doesn’t name its files to the reviewer or the writer', async () => {
    const { id, bob, owner } = await started()
    await bob.client.attach({ id, question: 1, file: csv('unsent.csv', 'a') })
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: aside(1) })
    await bob.client.attach({ id, question: 2, file: csv('sent.csv', 'b') })
    for (let n = 2; n < 8; n++) {
      script.say(reply([ask(`Question ${n + 1}?`)]))
      await bob.client.answer({ id, answer: says(n, `Answer ${n}`) })
    }
    await bob.client.attach({ id, question: 8, file: csv('typing.csv', 'c') })
    await bob.client.pause({ id, question: 8, draft: '' })
    await db.delete(schema.attachment).where(eq(schema.attachment.name, 'typing.csv'))
    script.say(nothingMore(), reply([ask('And?')]))
    await bob.client.start({ id })
    const reading = JSON.stringify(script.requests.at(-2)!.messages)
    expect(reading).toContain('queue_follow_ups')
    expect(reading).toContain('sent.csv')
    expect(reading).not.toContain('unsent.csv')
    // The reviewer knows it is coming back, so it isn't a gap to ask about again.
    expect(reading).toMatch(/set_aside.*How do orders arrive\?/)

    await bob.client.attach({ id, question: 9, file: csv('later.csv', 'd') })
    script.say(new Error('no document needed'))
    await expect(owner.owner.draftDocument({ id })).rejects.toThrow()
    expect(lastSent()).toContain('sent.csv')
    for (const name of ['unsent.csv', 'later.csv']) expect(lastSent()).not.toContain(name)
  })

  it('stays on screen as it was when the next question can’t be fetched', async () => {
    const { id, bob } = await started()
    script.say(new Error('overloaded'))
    await expect(bob.client.answer({ id, answer: aside(1, 'About forty', 'By phone') })).rejects.toThrow('try again')
    expect(await bob.client.interview({ id })).toMatchObject({
      number: 1,
      draft: 'About forty',
      choice: 'By phone',
      setAside: [],
    })
    script.say(reply([ask('Who answers the phone?')]))
    expect(await bob.client.answer({ id, answer: aside(1, 'About forty', 'By phone') })).toMatchObject({
      number: 2,
      setAside: [{ number: 1 }],
    })
  })

  it('is set aside once, however often it’s pressed, and a blank press from another tab wipes nothing', async () => {
    const { id, bob } = await started()
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: aside(1, 'About forty', 'By phone') })
    // An older page sends no words. "Save and exit" there sends a blank draft and no option.
    await bob.client.answer({ id, answer: aside(1) })
    await bob.client.pause({ id, question: 1, draft: '' })
    expect((await exchanges())[0]).toMatchObject({ draft: 'About forty', choice: 'By phone', answer: null })
    expect(script.requests).toHaveLength(2)
    // This page says so when it was cleared.
    await bob.client.keep({ id, question: 1, draft: '', choice: '' })
    expect((await exchanges())[0]).toMatchObject({ draft: '', choice: '' })
  })

  it('can be answered early, and the interviewer hears of it with the next answer', async () => {
    const { id, bob, owner } = await started()
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: aside(1) })
    await bob.client.keep({ id, question: 2, draft: 'Mostly me', choice: '' })
    await bob.client.attach({ id, question: 1, file: csv('slip.csv', 'flour,water') })
    const after = await bob.client.answer({ id, answer: await shown(says(1, 'About forty', 'By phone')) })
    // No call, and the question on screen is as they left it.
    expect(script.requests).toHaveLength(2)
    expect(after).toMatchObject({ number: 2, draft: 'Mostly me', setAside: [] })

    script.say(new Error('overloaded'))
    await expect(bob.client.answer({ id, answer: says(2, 'I do') })).rejects.toThrow()
    script.say(reply([ask('When?')]))
    await bob.client.answer({ id, answer: says(2, 'I do') })
    const heard = JSON.stringify(script.requests.at(-1)!.messages.at(-1))
    for (const word of ['came_back_to', 'How do orders arrive?', 'About forty', 'slip.csv', 'flour,water', 'I do']) {
      expect(heard).toContain(word)
    }
    // Told once, after a turn that worked.
    expect(await sessions()).toHaveLength(1)
    script.say(reply([ask('Where?')]))
    await bob.client.answer({ id, answer: says(3, 'Mornings') })
    expect(JSON.stringify(script.requests.at(-1)!.messages.at(-1))).not.toContain('came_back_to')
    expect((await exchanges())[0]).toMatchObject({ draft: '', choice: '', late: '' })

    // It sits under its own question.
    const { sessions: read } = await owner.owner.transcript({ id })
    expect(read[0]!.exchanges.at(-1)).toMatchObject({
      number: 1,
      answer: 'By phone\n\nAbout forty',
      setAside: false,
      files: [{ name: 'slip.csv' }],
    })
  })

  it('is told to a new session, with the rule not to ask it again', async () => {
    const { id, bob } = await started()
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: aside(1, 'About forty') })
    script.say(reply([ask('When?')]))
    await bob.client.answer({ id, answer: aside(2) })
    await bob.client.answer({ id, answer: says(2, 'I do') })
    await bob.client.pause({ id, question: 3, draft: '' })
    script.say(reply([ask('Where?')]))
    expect(await bob.client.start({ id })).toMatchObject({ number: 4, setAside: [{ number: 1, draft: 'About forty' }] })
    expect(lastSent()).toMatch(/set_aside.{0,80}How do orders arrive\?.*came_back_to.{0,80}Who answers the phone\?/)
    expect(lastSent()).not.toContain('About forty')
    expect(JSON.stringify(script.requests.at(-1)!.system)).toContain('don’t ask it again, even in other words')
  })

  it('works for someone partway through when the instructions change', async () => {
    const { id, bob } = await started()
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: says(1, 'By phone') })
    // As the version live before this left it, with a draft that holds the option too.
    await db.update(schema.interviewSession).set({ version: 'before' })
    await db.update(schema.exchange).set({ draft: 'Me\n\nmostly' }).where(eq(schema.exchange.number, 2))
    expect(await bob.client.interview({ id })).toMatchObject({ number: 2, draft: 'Me\n\nmostly', choice: '' })
    // Leaving and coming back shows the same question, with no call.
    await bob.client.pause({ id, question: 2, draft: 'Me\n\nmostly' })
    expect(await bob.client.start({ id })).toMatchObject({ number: 2, draft: 'Me\n\nmostly' })
    expect(script.requests).toHaveLength(2)

    script.say(reply([ask('When?')]))
    const next = await bob.client.answer({ id, answer: aside(2, 'Me\n\nmostly') })
    expect(next).toMatchObject({ number: 3, setAside: [{ number: 2, draft: 'Me\n\nmostly' }] })
    expect(await sessions()).toHaveLength(2)
    expect(script.requests.at(-1)!.messages).toHaveLength(1)
    expect(lastSent()).toContain('has just set aside the last question')
    expect(lastSent()).toMatch(/recent_exchanges.*By phone.*set_aside.*Who answers the phone\?/)
    expect(lastSent()).not.toContain('mostly')

    // And an answer, the ordinary way, is carried over whole.
    await db.update(schema.interviewSession).set({ version: 'before' })
    script.say(reply([ask('Where?')]))
    await bob.client.answer({ id, answer: says(3, 'Mornings') })
    expect(await sessions()).toHaveLength(3)
    expect(lastSent()).toMatch(/just_answered.*Mornings/)
    expect((await exchanges()).map((e) => e.answer)).toEqual(['By phone', null, 'Mornings', null])
  })

  it('comes back before the interview ends, one at a time, and the interviewer and reviewer read the answers', async () => {
    const setup = await started()
    const { id, bob } = setup
    script.say(reply([ask('What goes wrong?')]))
    await bob.client.answer({ id, answer: aside(1, 'About forty', 'By phone') })
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: aside(2) })
    script.say(reply([...(await marks()), done()]))
    const first = await bob.client.answer({ id, answer: says(3, 'I do') })
    expect(first).toMatchObject({
      stage: 'question',
      back: 'covered',
      number: 1,
      question: 'How do orders arrive?',
      draft: 'About forty',
      choice: 'By phone',
      setAside: [{ number: 2, question: 'What goes wrong?' }],
    })
    // Not the end yet, so the reviewer waits for these answers.
    expect(script.requests).toHaveLength(4)
    expect(await interview()).toMatchObject({ status: 'open', ending: 'covered' })

    // Leaving, a reload and a long absence all come back to it, with no call.
    expect(await bob.client.pause({ id, question: 1, draft: 'About fifty', choice: '' })).toMatchObject({
      stage: 'paused',
    })
    await db.update(schema.interviewSession).set({ lastActivityAt: new Date(Date.now() - 5 * HOUR) })
    expect(await bob.client.start({ id })).toMatchObject({ number: 1, back: 'covered', draft: 'About fifty' })
    expect(script.requests).toHaveLength(4)

    expect(await bob.client.answer({ id, answer: says(1, 'About fifty') })).toMatchObject({
      number: 2,
      back: 'covered',
      setAside: [],
    })
    expect(script.requests).toHaveLength(4)
    script.say(reply([done()]), nothingMore())
    expect(await bob.client.leaveOpen({ id, question: 2, sure: true })).toMatchObject({
      stage: 'finished',
      closing: 'All done, Bob.',
    })
    const [last, reading] = script.requests.slice(-2).map((r) => JSON.stringify(r.messages))
    expect(last).toContain('You had nothing more to ask')
    expect(last).toMatch(/came_back_to.*How do orders arrive\?.*About fifty.*What goes wrong\?.*Left open/)
    expect(reading).toMatch(/transcript.*How do orders arrive\?.*About fifty/)
    expect((await items()).filter((i) => i.kind === 'question')).toMatchObject([{ text: 'What goes wrong?' }])
    expect(await interview()).toMatchObject({ status: 'finished', ending: '' })
  })

  it('can lead to more questions, and one set aside then waits for the end again', async () => {
    const setup = await started()
    const { id, bob } = setup
    await atTheEnd(setup)
    script.say(reply([ask('Forty a day?')]))
    expect(await bob.client.answer({ id, answer: says(1, 'About forty') })).toMatchObject({
      number: 3,
      question: 'Forty a day?',
      back: '',
    })
    expect(await interview()).toMatchObject({ ending: '' })
    script.say(reply([ask('And on Saturdays?')]))
    expect(await bob.client.answer({ id, answer: aside(3) })).toMatchObject({ number: 4, back: '' })
  })

  it('goes on record as open when they still don’t know, and what they typed is deleted unsent', async () => {
    const setup = await started()
    const { id, bob, owner } = setup
    await bob.client.attach({ id, question: 1, file: csv('slip.csv', 'flour') })
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: aside(1, 'About forty') })
    await bob.client.leaveOpen({ id, question: 1, sure: true })
    // Once, however often it's pressed.
    expect(await bob.client.leaveOpen({ id, question: 1, sure: true })).toMatchObject({ number: 2, setAside: [] })
    expect(await items()).toMatchObject([{ kind: 'question', text: 'How do orders arrive?', closed: false }])
    expect((await exchanges())[0]).toMatchObject({ answer: 'Not sure. Left open.', draft: '' })
    expect(await db.select().from(schema.attachment)).toEqual([])
    expect(JSON.stringify(await owner.owner.transcript({ id }))).not.toMatch(/About forty|slip/)
    // The question on screen isn't set aside, so there is nothing to leave open.
    await bob.client.leaveOpen({ id, question: 2, sure: true })
    expect((await exchanges())[1]).toMatchObject({ answer: null })

    script.say(reply([ask('When?')]))
    await bob.client.answer({ id, answer: says(2, 'I do') })
    expect(lastSent()).toContain('Left open')
    expect(allSent()).not.toContain('About forty')
  })

  it('is left open when they finish early', async () => {
    const { id, bob, owner } = await started()
    await bob.client.attach({ id, question: 1, file: csv('slip.csv', 'flour') })
    for (const [n, next] of [
      [1, 'Who answers the phone?'],
      [2, 'When?'],
    ] as const) {
      script.say(reply([ask(next)]))
      await bob.client.answer({ id, answer: aside(n, `Words ${n}`) })
    }
    expect(await bob.client.finish({ id, setAside: [1, 2] })).toMatchObject({ stage: 'finished' })
    await bob.client.finish({ id, setAside: [] })
    expect((await items()).map((i) => [i.ref, i.text])).toEqual([
      ['f1', 'How do orders arrive?'],
      ['f2', 'Who answers the phone?'],
    ])
    const { toSortOut } = await owner.owner.interview({ id })
    expect(toSortOut).toHaveLength(2)
    const read = await owner.owner.transcript({ id })
    expect(read.sessions[0]!.exchanges.map((e) => e.answer)).toEqual(['Not sure. Left open.', 'Not sure. Left open.'])
    expect(JSON.stringify(read)).not.toMatch(/Words|slip/)
  })

  it('still comes back when they told the interviewer they want to stop, and then it just ends', async () => {
    const setup = await started()
    const { id, bob } = setup
    expect(await atTheEnd(setup, { client_asked_to_stop: true })).toMatchObject({ number: 1, back: 'stopped' })
    const calls = script.requests.length
    expect(await bob.client.answer({ id, answer: says(1, 'About forty') })).toMatchObject({
      stage: 'finished',
      closing: 'All done, Bob.',
    })
    expect(script.requests).toHaveLength(calls)
  })

  it('takes its answer even when the turn after it fails, and coming back carries on', async () => {
    const setup = await started()
    const { id, bob } = setup
    await atTheEnd(setup)
    script.say(new Error('overloaded'))
    await expect(bob.client.answer({ id, answer: says(1, 'About forty') })).rejects.toThrow()
    expect((await exchanges())[0]).toMatchObject({ answer: 'About forty', late: 'unread' })
    expect(await bob.client.interview({ id })).toMatchObject({ stage: 'paused' })
    // Sent again, as a page that lost the answer would.
    expect(await bob.client.answer({ id, answer: says(1, 'About forty') })).toMatchObject({ stage: 'paused' })
    script.say(reply([done()]), nothingMore())
    expect(await bob.client.start({ id })).toMatchObject({ stage: 'finished' })
    expect(JSON.stringify(script.requests.at(-2)!.messages)).toContain('About forty')
  })

  it('ends without another turn when the money has run out', async () => {
    const setup = await started()
    const { id } = setup
    await atTheEnd(setup)
    const tight = await callerFor(BOB, { INTERVIEW_BUDGET_USD: 0.001 })
    const calls = script.requests.length
    expect(await tight.client.interview({ id })).toMatchObject({ stage: 'question', number: 1, back: 'covered' })
    expect(await tight.client.answer({ id, answer: says(1, 'About forty') })).toMatchObject({
      stage: 'finished',
      closing: 'All done, Bob.',
    })
    expect(script.requests).toHaveLength(calls)
  })

  it('isn’t stuck when the last turn fails and that used up the money', async () => {
    const setup = await started()
    const { id, bob } = setup
    await atTheEnd(setup)
    script.say(new Error('overloaded'))
    await expect(bob.client.answer({ id, answer: says(1, 'About forty') })).rejects.toThrow()
    const tight = await callerFor(BOB, { INTERVIEW_BUDGET_USD: 0.001 })
    expect(await tight.client.interview({ id })).toMatchObject({ stage: 'paused' })
    expect(await tight.client.start({ id })).toMatchObject({ stage: 'finished' })
  })

  it.each([
    ['refused', () => reply([], 'refusal')],
    ['unreadable', () => Object.assign(new Error('locked PDF'), { status: 400 })],
  ])('is set aside again when its answer is %s, so it can’t block the rest', async (_, trouble) => {
    const { id, bob } = await started()
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: aside(1) })
    await bob.client.attach({ id, question: 1, file: csv('slip.csv', 'flour') })
    await bob.client.answer({ id, answer: await shown(says(1, 'About forty', 'By phone')) })
    script.say(trouble())
    await expect(bob.client.answer({ id, answer: says(2, 'I do') })).rejects.toThrow('set aside again')
    expect(await bob.client.interview({ id })).toMatchObject({
      number: 2,
      draft: 'I do',
      setAside: [
        { number: 1, draft: 'About forty', choice: 'By phone', files: [{ name: 'slip.csv' }], returned: true },
      ],
    })
    script.say(reply([ask('When?')]))
    expect(await bob.client.answer({ id, answer: says(2, 'I do') })).toMatchObject({ number: 3 })
    expect(lastSent()).not.toContain('About forty')
    // Nothing but their own answer to blame now.
    script.say(trouble())
    await expect(bob.client.answer({ id, answer: says(3, 'Mornings') })).rejects.not.toThrow('set aside again')
  })

  it('refuses other words for a question that already has an answer, rather than lose them quietly', async () => {
    const { id, bob } = await started()
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: aside(1) })
    await bob.client.answer({ id, answer: says(1, 'By phone') })
    expect(await bob.client.answer({ id, answer: says(1, 'By phone') })).toMatchObject({ number: 2 })
    await expect(bob.client.answer({ id, answer: says(1, 'By email') })).rejects.toThrow('already has an answer')
    expect((await exchanges())[0]).toMatchObject({ answer: 'By phone' })
  })

  describe('in two tabs', () => {
    it('is refused with other words once set aside, answered or replaced, so the page can keep them', async () => {
      const { id, bob } = await started()
      script.say(reply([ask('Who answers the phone?')]))
      await bob.client.answer({ id, answer: aside(1, 'Forty ') })
      // The same again is a second press, and a blank one is an older page.
      await bob.client.answer({ id, answer: aside(1, 'Forty ') })
      await bob.client.answer({ id, answer: aside(1) })
      await expect(bob.client.answer({ id, answer: aside(1, 'Fifty') })).rejects.toThrow('already set this question')
      expect((await exchanges())[0]).toMatchObject({ draft: 'Forty ' })
      await bob.client.answer({ id, answer: says(1, ' Forty\n') })
      expect((await exchanges())[0]).toMatchObject({ answer: 'Forty' })
      await bob.client.answer({ id, answer: aside(1) })
      await expect(bob.client.answer({ id, answer: aside(1, 'Fifty') })).rejects.toThrow('already has an answer')
      // Nothing typed, so the next visit asks something else in its place.
      await bob.client.pause({ id, question: 2, draft: '' })
      script.say(reply([ask('When?')]))
      await bob.client.start({ id })
      expect(await bob.client.answer({ id, answer: aside(2) })).toMatchObject({ number: 3 })
      await expect(bob.client.answer({ id, answer: says(2, 'I do') })).rejects.toThrow('moved on')
    })

    it('isn’t deleted by someone who didn’t know what was there', async () => {
      const { id, bob } = await started()
      script.say(reply([ask('Who answers the phone?')]))
      await bob.client.answer({ id, answer: aside(1) })
      await bob.client.attach({ id, question: 1, file: csv('slip.csv', 'flour') })
      await expect(bob.client.leaveOpen({ id, question: 1, sure: false })).rejects.toThrow('more here than you saw')
      await expect(bob.client.finish({ id, setAside: [] })).rejects.toThrow('set something aside since')
      // An older page says nothing about them at all.
      await expect(bob.client.finish({ id })).rejects.toThrow('Reload this page')
      expect(await bob.client.interview({ id })).toMatchObject({ setAside: [{ files: [{ name: 'slip.csv' }] }] })
      expect(await bob.client.finish({ id, setAside: [1] })).toMatchObject({ stage: 'finished' })
    })

    it('isn’t sent with a file that wasn’t on the page', async () => {
      const { id, bob } = await started()
      await bob.client.attach({ id, question: 1, file: csv('slip.csv', 'flour') })
      const [file] = await db.select().from(schema.attachment)
      const send = (files: string[]) => bob.client.answer({ id, answer: { ...says(1, 'By phone'), files } })
      await expect(send([])).rejects.toThrow('files here have changed')
      await expect(send([file!.id, 'since taken off'])).rejects.toThrow('files here have changed')
      expect((await exchanges())[0]).toMatchObject({ answer: null })
      script.say(reply([ask('Who answers the phone?')]))
      await bob.client.answer({ id, answer: aside(1) })
      // An older page can't show it once it is set aside, or say so.
      await expect(bob.client.answer({ id, answer: says(1, 'By phone') })).rejects.toThrow('Reload this page')
      expect(await send([file!.id])).toMatchObject({ number: 2, setAside: [] })
    })

    it('is kept as it stood, whatever another tab saves while the next question is thought of', async () => {
      const { id, bob } = await started()
      const { respond } = script.model
      script.say(reply([ask('Who answers the phone?')]))
      script.model.respond = async (request) => {
        await bob.client.pause({ id, question: 1, draft: '' })
        return respond(request)
      }
      const same = await callerFor(BOB)
      await same.client.answer({ id, answer: aside(1, 'About forty', 'By phone') })
      expect((await exchanges())[0]).toMatchObject({ draft: 'About forty', choice: 'By phone', answer: null })
    })

    it('says what the last answers were, so a page can tell whether its own arrived', async () => {
      const { id, bob } = await started()
      script.say(reply([ask('Who answers the phone?')]))
      const next = await bob.client.answer({ id, answer: says(1, ' About forty', 'By phone') })
      expect(next).toMatchObject({ latest: [{ number: 1, answer: 'By phone\n\nAbout forty' }] })
    })

    it('keeps what was saved when an older page sets it aside, but not what a newer one cleared', async () => {
      const { id, bob } = await started()
      await bob.client.pause({ id, question: 1, draft: 'About forty' })
      await bob.client.start({ id })
      script.say(reply([ask('Who answers the phone?')]))
      await bob.client.answer({ id, answer: aside(1) })
      expect((await exchanges())[0]).toMatchObject({ draft: 'About forty', answer: null })
      await bob.client.pause({ id, question: 2, draft: 'I do' })
      await bob.client.start({ id })
      script.say(reply([ask('When?')]))
      await bob.client.answer({ id, answer: { ...aside(2), files: [] } })
      expect((await exchanges())[1]).toMatchObject({ draft: '', answer: null })
    })

    it('tells an older page, which can only set it aside again, to reload', async () => {
      const setup = await started()
      await atTheEnd(setup)
      const again = setup.bob.client.answer({ id: setup.id, answer: aside(1) })
      await expect(again).rejects.toThrow('Reload this page')
      expect((await exchanges())[0]).toMatchObject({ answer: null, draft: 'About forty' })
    })
  })

  describe('when the server is cut off partway', () => {
    /** Runs `step` up to the statement that would break `rule`. */
    const cutOff = async (table: string, rule: string, step: () => Promise<unknown>) => {
      await db.execute(sql.raw(`alter table ${table} add constraint cut_off check (${rule}) not valid`))
      try {
        await expect(step()).rejects.toThrow()
      } finally {
        await db.execute(sql.raw(`alter table ${table} drop constraint cut_off`))
      }
      await db.update(schema.interview).set({ busyUntil: null })
    }

    it.each([
      ['answered', says(1, 'About forty'), { answer: 'About forty' }],
      ['set aside', aside(1, 'About forty'), { answer: null, draft: 'About forty' }],
    ])('is still %s when that happens before the next one is stored', async (_, answer, kept) => {
      const { id, bob } = await started()
      const noted = call('propose_requirement', {
        topic_ref: 't1',
        requirement: 'Forty orders a day',
        priority: 'must',
      })
      script.say(reply([noted, ask('Who answers the phone?')]))
      await cutOff('exchange', 'number < 2', () => bob.client.answer({ id, answer }))
      expect(await bob.client.interview({ id })).toMatchObject({ stage: 'paused' })
      script.say(reply([ask('Who answers the phone?')]))
      expect(await bob.client.start({ id })).toMatchObject({ number: 2, question: 'Who answers the phone?' })
      expect((await exchanges())[0]).toMatchObject(kept)
      expect((await exchanges())[0]!.setAsideAt === null).toBe(kept.answer !== null)
      // What the interviewer made of it is there too.
      expect((await items()).map((i) => i.text)).toEqual(['Forty orders a day'])
    })

    it.each(['same', 'new'])(
      'is still on screen as typed when nothing of the turn was stored, in the %s session',
      async (which) => {
        const { id, bob } = await started()
        if (which === 'new') await db.update(schema.interviewSession).set({ version: 'before' })
        script.say(reply([ask('Who answers the phone?')]))
        await cutOff('exchange', 'answer is null', () => bob.client.answer({ id, answer: says(1, 'About forty') }))
        expect(await bob.client.interview({ id })).toMatchObject({ number: 1, draft: 'About forty' })
        // Neither half of it: no history, and no new session.
        expect(await db.select().from(schema.interviewMessage)).toHaveLength(2)
        expect(await sessions()).toHaveLength(1)
      },
    )

    it('ends for someone who had finished early, rather than show their question again', async () => {
      const { id, bob } = await started()
      script.say(reply([ask('Who answers the phone?')]))
      await bob.client.answer({ id, answer: aside(1, 'About forty') })
      const calls = script.requests.length
      await cutOff('interview', "status <> 'finished'", () => bob.client.finish({ id, setAside: [1] }))
      expect(await bob.client.interview({ id })).toMatchObject({ stage: 'paused' })
      // From a tab still showing it. It counts, and nothing more is asked.
      expect(await bob.client.answer({ id, answer: says(2, 'I do') })).toMatchObject({ stage: 'finished' })
      expect((await exchanges())[1]).toMatchObject({ answer: 'I do' })
      expect(script.requests).toHaveLength(calls)
    })

    it.each([
      ['asked to stop', true],
      ['had nothing left to be asked', false],
    ])('still ends, and keeps the late answer it took in, when the client %s', async (_, client_asked_to_stop) => {
      const { id, bob } = await started()
      script.say(reply([ask('Who answers the phone?')]))
      await bob.client.answer({ id, answer: aside(1) })
      await bob.client.answer({ id, answer: says(1, 'By phone') })
      script.say(reply([...(await marks()), done({ client_asked_to_stop })]), nothingMore())
      await cutOff('interview', "status <> 'finished'", () => bob.client.answer({ id, answer: says(2, 'I do') }))
      expect(await interview()).toMatchObject({ ending: client_asked_to_stop ? 'stopped' : 'covered' })
      expect((await exchanges())[0]).toMatchObject({ answer: 'By phone', late: '' })
      const calls = script.requests.length
      if (!client_asked_to_stop) script.say(reply([done()]), nothingMore())
      expect(await bob.client.start({ id })).toMatchObject({ stage: 'finished', closing: 'All done, Bob.' })
      if (client_asked_to_stop) expect(script.requests).toHaveLength(calls)
    })

    it('doesn’t go on asking someone who had finished', async () => {
      const setup = await started()
      const { id, bob } = setup
      await atTheEnd(setup)
      await cutOff('interview', "status <> 'finished'", () => bob.client.finish({ id, setAside: [1] }))
      const calls = script.requests.length
      expect(await bob.client.start({ id })).toMatchObject({ stage: 'finished' })
      expect(script.requests).toHaveLength(calls)
    })
  })

  it('ends when the last turn is turned down for good and there is nothing to give back', async () => {
    const setup = await started()
    const { id, bob } = setup
    await atTheEnd(setup)
    script.say(Object.assign(new Error('too long'), { status: 413 }))
    expect(await bob.client.answer({ id, answer: says(1, 'About forty') })).toMatchObject({ stage: 'finished' })
    expect((await exchanges())[0]).toMatchObject({ answer: 'About forty' })
  })

  it('ends on the second try when the last turn keeps failing', async () => {
    const setup = await started()
    const { id, bob } = setup
    await atTheEnd(setup)
    script.say(new Error('overloaded'))
    await expect(bob.client.answer({ id, answer: says(1, 'About forty') })).rejects.toThrow()
    script.say(new Error('overloaded'))
    expect(await bob.client.start({ id })).toMatchObject({ stage: 'finished' })
  })

  it('stays answered in a later round, whatever its file is like', async () => {
    const { id, bob } = await started()
    await bob.client.attach({ id, question: 1, file: csv('locked.csv', 'x') })
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: aside(1) })
    await bob.client.answer({ id, answer: await shown(says(1, 'Here')) })
    await bob.client.finish({ id, setAside: [] })
    expect((await exchanges())[0]).toMatchObject({ answer: 'Here', late: '', draft: '' })
  })

  it('isn’t given back while the answer sent with it has a file that may be to blame', async () => {
    const { id, bob } = await started()
    await bob.client.attach({ id, question: 1, file: csv('fine.csv', 'flour') })
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: aside(1) })
    await bob.client.answer({ id, answer: await shown(says(1, 'Here')) })
    await bob.client.attach({ id, question: 2, file: csv('locked.csv', 'x') })
    script.say(Object.assign(new Error('locked PDF'), { status: 400 }))
    await expect(bob.client.answer({ id, answer: says(2, 'And here') })).rejects.toThrow('take the file off')
    expect((await exchanges())[0]).toMatchObject({ answer: 'Here', late: 'unread' })
  })

  it('gives back only the answers a file could have spoiled, and lets the reviewer read what replaces them', async () => {
    const { id, bob } = await started()
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: aside(1) })
    script.say(reply([ask('When?')]))
    await bob.client.answer({ id, answer: aside(2) })
    await bob.client.attach({ id, question: 2, file: csv('slip.csv', 'flour') })
    await bob.client.answer({ id, answer: says(1, 'By phone') })
    await bob.client.answer({ id, answer: await shown(says(2, 'I do')) })
    await db.update(schema.interview).set({ reviewedAnswers: 2 })
    // The file can't be opened with a new secret.
    const later = await callerFor(BOB, { BETTER_AUTH_SECRET: 'y'.repeat(40) })
    await expect(later.client.answer({ id, answer: says(3, 'Mornings') })).rejects.toThrow('set aside again')
    expect(await exchanges()).toMatchObject([
      { answer: 'By phone', late: 'unread' },
      { answer: null, late: 'returned', draft: 'I do' },
      { answer: null, draft: 'Mornings' },
    ])
    expect(await interview()).toMatchObject({ reviewedAnswers: 1 })
  })

  it('is given back alone when its file is known to be the one', async () => {
    const { id, bob } = await started()
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: aside(1) })
    script.say(reply([ask('When?')]))
    await bob.client.answer({ id, answer: aside(2) })
    const later = await callerFor(BOB, { BETTER_AUTH_SECRET: 'y'.repeat(40) })
    await bob.client.attach({ id, question: 1, file: csv('old.csv', 'flour') })
    await later.client.attach({ id, question: 2, file: csv('new.csv', 'flour') })
    await later.client.answer({ id, answer: await shown(says(1, 'Here')) })
    await later.client.answer({ id, answer: await shown(says(2, 'And here')) })
    await expect(later.client.answer({ id, answer: says(3, 'Mornings') })).rejects.toThrow('set aside again')
    expect((await exchanges()).slice(0, 2)).toMatchObject([
      { answer: null, late: 'returned' },
      { answer: 'And here', late: 'unread' },
    ])
  })

  it('gets the reviewer’s last reading, not one for between sessions, once they have come back', async () => {
    const { id, bob } = await started()
    script.say(reply([ask('Question 2?')]))
    await bob.client.answer({ id, answer: aside(1) })
    for (let n = 2; n < 7; n++) {
      script.say(reply([ask(`Question ${n + 1}?`)]))
      await bob.client.answer({ id, answer: says(n, `Answer ${n}`) })
    }
    script.say(reply([...(await marks()), done()]))
    await bob.client.answer({ id, answer: says(7, 'Answer 7') })
    script.say(reply([done()]), nothingMore())
    expect(await bob.client.answer({ id, answer: says(1, 'By phone') })).toMatchObject({ stage: 'finished' })
    expect(lastSent()).toContain('By phone')
    expect(await interview()).toMatchObject({ reviewPasses: 1, reviewedAnswers: 7 })
  })

  it('is still new to the reviewer when it takes the place of an answer that failed', async () => {
    const { id, bob } = await started()
    for (let n = 1; n < 6; n++) {
      script.say(reply([ask(`Question ${n + 1}?`)]))
      await bob.client.answer({ id, answer: says(n, `Answer ${n}`) })
    }
    await db.update(schema.interviewSession).set({ version: 'before' })
    script.say(nothingMore(), new Error('overloaded'))
    await expect(bob.client.answer({ id, answer: says(6, 'First words') })).rejects.toThrow()
    expect(await interview()).toMatchObject({ reviewPasses: 1, reviewedAnswers: 5 })
  })

  it('hands over late files in the order of their questions', async () => {
    const { id, bob } = await started()
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: aside(1) })
    script.say(reply([ask('When?')]))
    await bob.client.answer({ id, answer: aside(2) })
    await bob.client.attach({ id, question: 2, file: csv('b.csv', 'second') })
    await bob.client.attach({ id, question: 1, file: csv('a.csv', 'first') })
    await bob.client.answer({ id, answer: await shown(says(2, 'I do')) })
    await bob.client.answer({ id, answer: await shown(says(1, 'By phone')) })
    script.say(reply([ask('Where?')]))
    await bob.client.answer({ id, answer: says(3, 'Mornings') })
    expect(lastSent()).toMatch(/"data":"first".*"data":"second"/)
  })

  it('isn’t shown as the question on screen when the step was cut short before the next one', async () => {
    const { id, bob } = await started()
    await db.update(schema.exchange).set({ setAsideAt: new Date(), draft: 'Hm' })
    expect(await bob.client.interview({ id })).toMatchObject({ stage: 'paused' })
    script.say(reply([ask('Who answers the phone?')]))
    expect(await bob.client.start({ id })).toMatchObject({ number: 2, setAside: [{ number: 1, draft: 'Hm' }] })
  })

  it('leaves a question the owner adds after the end for the next round, though “done” is pressed again', async () => {
    const { id, bob, owner } = await started()
    await bob.client.finish({ id })
    await owner.owner.addQuestion({ id, text: 'Do cafes pay monthly?' })
    await bob.client.finish({ id })
    expect((await owner.owner.interview({ id })).waiting).toMatchObject([{ text: 'Do cafes pay monthly?' }])
  })

  it('counts a picked option as something to come back to', async () => {
    const { id, bob } = await started()
    await bob.client.pause({ id, question: 1, draft: '', choice: 'By email' })
    expect(await bob.client.start({ id })).toMatchObject({ number: 1, choice: 'By email', draft: '' })
    expect(script.requests).toHaveLength(1)
  })

  it('names the file sent with the last answer to the reviewer', async () => {
    const { id, bob } = await started()
    await bob.client.attach({ id, question: 1, file: csv('slip.csv', 'flour') })
    script.say(reply([...(await marks()), done()]), nothingMore())
    await bob.client.answer({ id, answer: says(1, 'Here') })
    expect(lastSent()).toMatch(/attached_files.*slip\.csv/)
  })

  it('takes an answer from a tab still showing it', async () => {
    const { id, bob } = await started()
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: aside(1, 'Hm') })
    expect(await bob.client.answer({ id, answer: says(1, 'By phone') })).toMatchObject({ number: 2, setAside: [] })
    expect((await exchanges())[0]).toMatchObject({ answer: 'By phone' })
  })

  it('takes a file off too, and only its own client can touch it', async () => {
    const { id, bob, owner } = await started()
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: aside(1, 'About forty') })
    await bob.client.attach({ id, question: 1, file: csv('slip.csv', 'flour') })
    const [file] = await db.select().from(schema.attachment)
    expect(await bob.client.removeFile({ id, question: 1, fileId: file!.id })).toMatchObject({
      setAside: [{ number: 1, files: [] }],
    })
    await expect(owner.client.keep({ id, question: 1, draft: 'Mine now' })).rejects.toThrow('isn’t here')
    await expect(owner.client.leaveOpen({ id, question: 1, sure: true })).rejects.toThrow('isn’t here')
    await expect(owner.client.answer({ id, answer: says(1, 'Mine now') })).rejects.toThrow('isn’t here')
    expect((await exchanges())[0]).toMatchObject({ draft: 'About forty', answer: null })
  })

  it('waits its turn while another tab is mid-step', async () => {
    const { id, bob } = await started()
    script.say(reply([ask('Who answers the phone?')]))
    await bob.client.answer({ id, answer: aside(1, 'About forty') })
    await db.update(schema.interview).set({ busyUntil: new Date(Date.now() + 60_000) })
    await expect(bob.client.answer({ id, answer: says(1, 'Forty') })).rejects.toThrow('Still working')
    await expect(bob.client.leaveOpen({ id, question: 1, sure: true })).rejects.toThrow('Still working')
    expect((await exchanges())[0]).toMatchObject({ draft: 'About forty', answer: null })
  })

  it('isn’t near the end any more when the owner adds a question during the last turn', async () => {
    const { id, owner } = await started()
    script.say(reply([...(await marks()), done()]), nothingMore())
    const { respond } = script.model
    script.model.respond = async (request) => {
      if (script.requests.length === 1) await owner.owner.addQuestion({ id, text: 'Do cafes pay monthly?' })
      return respond(request)
    }
    const during = await callerFor(BOB)
    expect(await during.client.answer({ id, answer: says(1, 'By phone') })).toMatchObject({ stage: 'paused' })
    expect(await interview()).toMatchObject({ status: 'open', ending: '', closing: '' })
  })

  it('takes in a question the owner added while they were going back', async () => {
    const setup = await started()
    const { id, bob, owner } = setup
    await atTheEnd(setup)
    await owner.owner.addQuestion({ id, text: 'Do cafes pay monthly?' })
    script.say(reply([ask('Do cafes pay monthly?')]))
    expect(await bob.client.answer({ id, answer: says(1, 'About forty') })).toMatchObject({ number: 3, back: '' })
    expect(lastSent()).toContain('Do cafes pay monthly?')
  })

  it('lets the interviewer finish once it has closed the follow-up a question came from', async () => {
    const { id, bob, owner } = await started()
    await owner.owner.addQuestion({ id, text: 'Do cafes pay monthly?' })
    script.say(reply([ask('How do cafes pay?')]))
    await bob.client.answer({ id, answer: says(1, 'By phone') })
    const [followUp] = await items()
    script.say(reply([...(await marks()), done()]), reply([call('close_item', { item_ref: followUp!.ref }), done()]))
    expect(await bob.client.answer({ id, answer: aside(2) })).toMatchObject({ number: 2, back: 'covered' })
    expect(lastSent()).toContain('already answered or set aside')
    // The newest question, but nobody is on its topic now.
    expect(await owner.owner.interview({ id })).toMatchObject({ stage: 'open', currentRef: '' })
  })

  it('keeps an answer that came in as the money ran out, for when there is more', async () => {
    const { id, bob } = await started()
    await db.update(schema.interview).set({ costMicros: 99_000_000 })
    expect(await bob.client.answer({ id, answer: says(1, 'About forty', 'By phone') })).toMatchObject({
      stage: 'budget',
    })
    await db.update(schema.interview).set({ costMicros: 0 })
    expect(await bob.client.interview({ id })).toMatchObject({ number: 1, draft: 'About forty', choice: 'By phone' })
  })

  describe('in a trial', () => {
    /** Answers on from the question given, up to the last one. */
    const upToTheLast = async ({ id, bob }: Setup, from: number) => {
      for (let n = from; n < TRIAL_QUESTIONS; n++) {
        script.say(reply([ask(`Question ${n + 1}?`)]))
        await bob.client.answer({ id, answer: says(n, `Answer ${n}`) })
      }
    }
    const summary = () =>
      reply([
        call('write_summary', { title: 'Orders', problem: 'Lost slips.', users: 'Bakers.', must_do: ['x'], open: [] }),
      ])

    it('uses up no question by going back, and comes back after the last one', async () => {
      const setup = await trying()
      const { id, bob } = setup
      script.say(reply([ask('Question 2?')]))
      await bob.client.answer({ id, answer: aside(1, 'Hm') })
      await upToTheLast(setup, 2)
      const calls = script.requests.length
      expect(await bob.client.answer({ id, answer: aside(TRIAL_QUESTIONS, 'Dunno') })).toMatchObject({
        number: 1,
        back: 'covered',
        draft: 'Hm',
        setAside: [{ number: TRIAL_QUESTIONS, draft: 'Dunno' }],
      })
      await bob.client.pause({ id, question: 1, draft: 'Hm', choice: '' })
      expect(await bob.client.start({ id })).toMatchObject({ number: 1 })
      await bob.client.answer({ id, answer: says(1, 'By phone') })
      expect(script.requests).toHaveLength(calls)
      script.say(summary())
      expect(await bob.client.answer({ id, answer: says(TRIAL_QUESTIONS, 'Yes') })).toMatchObject({ stage: 'finished' })
      expect(script.requests).toHaveLength(calls + 1)
      expect(lastSent()).toMatch(/By phone.*Yes/)
      expect(await exchanges()).toHaveLength(TRIAL_QUESTIONS)
      expect(await bob.trial.view({ id })).toMatchObject({ stage: 'ready' })
    })

    it('comes back after the last answer too', async () => {
      const setup = await trying()
      const { id, bob } = setup
      script.say(reply([ask('Question 2?')]))
      await bob.client.answer({ id, answer: aside(1, 'Hm') })
      await upToTheLast(setup, 2)
      expect(await bob.client.answer({ id, answer: says(TRIAL_QUESTIONS, 'Yes') })).toMatchObject({
        number: 1,
        back: 'covered',
      })
      expect((await exchanges()).at(-1)).toMatchObject({ answer: 'Yes', draft: '' })
      script.say(summary())
      expect(await bob.client.leaveOpen({ id, question: 1, sure: true })).toMatchObject({ stage: 'finished' })
      // Left open, it isn't one of their answers.
      expect(await bob.trial.view({ id })).toMatchObject({ stage: 'ready', answers: TRIAL_QUESTIONS - 1 })
    })

    it('takes the answer that comes in as the money runs out', async () => {
      const { id, bob } = await trying()
      await db.update(schema.interview).set({ costMicros: 1_000_000 })
      expect(await bob.client.answer({ id, answer: says(1, 'By phone') })).toMatchObject({ stage: 'budget' })
      script.say(summary())
      await bob.client.finish({ id, setAside: [] })
      expect(await bob.trial.view({ id })).toMatchObject({ stage: 'ready', answers: 1 })
    })

    it('takes its last answer though the money has run out', async () => {
      const setup = await trying()
      const { id, bob } = setup
      await upToTheLast(setup, 1)
      await db.update(schema.interview).set({ costMicros: 1_000_000 })
      script.say(summary())
      expect(await bob.client.answer({ id, answer: says(TRIAL_QUESTIONS, 'Yes') })).toMatchObject({ stage: 'finished' })
      expect((await exchanges()).at(-1)).toMatchObject({ answer: 'Yes' })
    })

    it('takes the answer of a turn that failed and used up the money', async () => {
      const { id, bob } = await trying()
      await db.update(schema.interview).set({ costMicros: 999_999 })
      script.say(reply([], 'refusal'))
      expect(await bob.client.answer({ id, answer: says(1, 'By phone') })).toMatchObject({ stage: 'budget' })
      expect((await exchanges())[0]).toMatchObject({ answer: 'By phone' })
    })

    it('keeps a late answer for the interviewer, in case the try goes on as a project', async () => {
      const { id, bob } = await trying()
      script.say(reply([ask('Question 2?')]))
      await bob.client.answer({ id, answer: aside(1) })
      await bob.client.answer({ id, answer: says(1, 'By phone') })
      script.say(summary())
      await bob.client.finish({ id, setAside: [] })
      expect((await exchanges())[0]).toMatchObject({ answer: 'By phone', late: 'unread' })
    })

    it('counts an answer that reads like one left open, though it was set aside before', async () => {
      const { id, bob } = await trying()
      script.say(reply([ask('Question 2?')]))
      await bob.client.answer({ id, answer: aside(1) })
      await bob.client.answer({ id, answer: says(1, 'Not sure. Left open.') })
      script.say(summary())
      await bob.client.finish({ id, setAside: [] })
      expect(await bob.trial.view({ id })).toMatchObject({ stage: 'ready', answers: 1 })
    })

    it('has nothing to sum up when everything was left open', async () => {
      const { id, bob } = await trying()
      script.say(reply([ask('Question 2?')]))
      await bob.client.answer({ id, answer: aside(1, 'Hm') })
      const calls = script.requests.length
      await bob.client.finish({ id, setAside: [1] })
      expect(await bob.trial.view({ id })).toMatchObject({ stage: 'empty' })
      expect(script.requests).toHaveLength(calls)
    })

    it('can be gone through once the try’s money has run out', async () => {
      const { id, bob } = await trying()
      script.say(reply([ask('Question 2?')]))
      await bob.client.answer({ id, answer: aside(1, 'Hm') })
      await db.update(schema.interview).set({ costMicros: 1_000_000 })
      expect(await bob.client.interview({ id })).toMatchObject({ number: 1, back: 'stopped', draft: 'Hm' })
      await bob.client.pause({ id, question: 1, draft: 'Hm', choice: '' })
      expect(await bob.client.start({ id })).toMatchObject({ number: 1, back: 'stopped' })
      script.say(summary())
      expect(await bob.client.answer({ id, answer: says(1, 'By phone') })).toMatchObject({ stage: 'finished' })
    })
  })
})
