import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ensureAccounts } from '../server/accounts.js'
import { schema, type Db } from '../server/db/client.js'
import type { Email } from '../server/email/email.js'
import { parseEnv } from '../server/env.js'
import { appRouter } from '../server/router.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { ask, call, reply, scripted } from './scripted.js'

const url = process.env.DATABASE_URL
const OWNER = 'owner@example.com'
const BOB = 'bob@example.com'
const ANN = 'ann@example.com'

// Needs Postgres, like the sign-in tests.
describe.skipIf(!url)('the client’s interview', () => {
  const pool = new pg.Pool({ connectionString: url })
  const db = drizzle({ client: pool, schema }) as unknown as Db
  const env = parseEnv({ DATABASE_URL: url, BETTER_AUTH_SECRET: 'x'.repeat(40), OWNER_EMAIL: OWNER })
  const email = { send: async (_: Email) => {} }
  let script = scripted()

  const callerFor = async (address: string, overrides: { env?: typeof env; model?: null } = {}) => {
    const [row] = await db.select().from(schema.user).where(eq(schema.user.email, address))
    const user: SessionUser = {
      id: row!.id,
      email: row!.email,
      role: row!.role,
      twoFactorEnabled: row!.role === 'owner',
      signedInAt: new Date(),
    }
    const model = overrides.model === null ? undefined : script.model
    return createCallerFactory(appRouter)({ user, deps: { db, env: overrides.env ?? env, email, model } })
  }

  const invited = async (clientEmail: string, name = 'Bakery orders') => {
    const owner = await callerFor(OWNER)
    const { id } = await owner.owner.createProject({ clientEmail, name, clientName: 'Bob' })
    await owner.owner.invite({ id, fromName: 'Bill' })
    return id
  }
  const started = async (id: string, question = 'How do orders arrive?') => {
    const bob = await callerFor(BOB)
    script.say(reply([ask(question)]))
    const view = await bob.client.start({ id })
    return { bob, view }
  }
  const says = (question: number, text: string) => ({ question, text, choice: '', skipped: false })
  const lastSent = () => JSON.stringify(script.requests.at(-1)!.messages)
  const sessions = () => db.select().from(schema.interviewSession).orderBy(schema.interviewSession.number)

  beforeAll(async () => {
    await migrate(drizzle({ client: pool }), { migrationsFolder: 'drizzle' })
  })
  beforeEach(async () => {
    await db.execute(sql`truncate "user", verification, rate_limit, project cascade`)
    await ensureAccounts(db, { OWNER_EMAIL: OWNER })
    script = scripted()
  })
  afterAll(() => pool.end())

  it('calls no model until the client presses Start', async () => {
    const id = await invited(BOB)
    const bob = await callerFor(BOB)
    expect(await bob.client.interview({ id })).toMatchObject({ stage: 'intro', ownerName: 'Bill' })
    expect(script.requests).toHaveLength(0)
  })

  it('says it is not ready without a key', async () => {
    const id = await invited(BOB)
    const bob = await callerFor(BOB, { model: null })
    expect(await bob.client.interview({ id })).toMatchObject({ stage: 'unavailable' })
    await expect(bob.client.start({ id })).rejects.toThrow('isn’t ready')
  })

  it('asks one question at a time and remembers the answers', async () => {
    const id = await invited(BOB)
    const { bob, view } = await started(id)
    expect(view).toMatchObject({ stage: 'question', number: 1, question: 'How do orders arrive?' })

    script.say(reply([call('record_answer', { topic_ref: 't1', summary: 'By phone' }), ask('Who answers?')]))
    const next = await bob.client.answer({ id, answer: says(1, 'By phone, mostly') })
    expect(next).toMatchObject({ stage: 'question', number: 2, question: 'Who answers?' })
    expect(lastSent()).toContain('By phone, mostly')
    expect(await db.select().from(schema.interviewItem)).toMatchObject([{ ref: 'f1', text: 'By phone' }])
    const [first] = await db.select().from(schema.exchange).orderBy(schema.exchange.number)
    expect(first).toMatchObject({ answer: 'By phone, mostly', draft: '' })

    // The history is only added to, so the model's cache and thinking stay good.
    const earlier = script.requests[0]!.messages
    expect(JSON.stringify(script.requests[1]!.messages.slice(0, earlier.length))).toBe(JSON.stringify(earlier))
  })

  it('ignores a second press', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    script.say(reply([ask('Who answers?')]))
    await bob.client.answer({ id, answer: says(1, 'Phone') })
    expect(await bob.client.answer({ id, answer: says(1, 'Phone') })).toMatchObject({ number: 2 })
    expect(script.requests).toHaveLength(2)
  })

  it('takes one turn at a time', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    await db.update(schema.interview).set({ busyUntil: new Date(Date.now() + 60_000) })
    await expect(bob.client.answer({ id, answer: says(1, 'Phone') })).rejects.toThrow('Still working')
  })

  it('keeps the answer when the model fails, and takes it the next time', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    script.say(new Error('overloaded'))
    await expect(bob.client.answer({ id, answer: says(1, 'Phone') })).rejects.toThrow('try again')
    expect(await bob.client.interview({ id })).toMatchObject({ number: 1, draft: 'Phone' })
    script.say(reply([ask('Who answers?')]))
    expect(await bob.client.answer({ id, answer: says(1, 'Phone') })).toMatchObject({ number: 2 })
    expect(await sessions()).toHaveLength(1)
  })

  it('comes back after a save with a new session and a recap', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    script.say(reply([ask('Who answers?')]))
    await bob.client.answer({ id, answer: says(1, 'Phone') })
    expect(await bob.client.pause({ id, question: 2, draft: '' })).toMatchObject({ stage: 'paused' })

    script.say(reply([ask('Who answers the phone?', { recap: ['Orders come by phone'] })]))
    const back = await bob.client.start({ id })
    expect(back).toMatchObject({ stage: 'question', number: 3, recap: ['Orders come by phone'] })
    expect(await sessions()).toHaveLength(2)
    const brief = script.requests.at(-1)!.messages
    expect(brief).toHaveLength(1)
    expect(lastSent()).toContain('The client has come back')
    expect(lastSent()).toContain('How do orders arrive?')
  })

  it('brings back the same question when something was typed or attached for it', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    await bob.client.pause({ id, question: 1, draft: 'half typed' })
    expect(await bob.client.start({ id })).toMatchObject({
      number: 1,
      question: 'How do orders arrive?',
      draft: 'half typed',
    })

    const data = Buffer.from('a,b').toString('base64')
    await bob.client.attach({ id, question: 1, file: { name: 'list.csv', type: 'text/csv', data } })
    await bob.client.pause({ id, question: 1, draft: '' })
    await db.update(schema.interviewSession).set({ lastActivityAt: new Date(Date.now() - 5 * 60 * 60 * 1000) })
    expect(await bob.client.start({ id })).toMatchObject({ number: 1, files: [{ name: 'list.csv' }] })
    expect(script.requests).toHaveLength(1)
    expect(await sessions()).toHaveLength(1)

    script.say(reply([ask('Who answers?')]))
    expect(await bob.client.answer({ id, answer: says(1, 'By phone') })).toMatchObject({ number: 2 })
  })

  it('starts a new session for an answer from a tab left open for hours', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    await db.update(schema.interviewSession).set({ lastActivityAt: new Date(Date.now() - 5 * 60 * 60 * 1000) })
    expect(await bob.client.interview({ id })).toMatchObject({ stage: 'paused' })
    script.say(reply([ask('Who answers?')]))
    expect(await bob.client.answer({ id, answer: says(1, 'By carrier pigeon') })).toMatchObject({ number: 2 })
    expect(await sessions()).toHaveLength(2)
    expect(lastSent()).toContain('just_answered')
    expect(lastSent()).toContain('By carrier pigeon')
  })

  it('finishes when the interviewer is done, or the client says so', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    expect(await bob.client.finish({ id })).toMatchObject({ stage: 'finished' })
    const topics = await db.select().from(schema.interviewTopic)
    expect(new Set(topics.map((t) => t.status))).toEqual(new Set(['open']))
    expect(await bob.client.start({ id })).toMatchObject({ stage: 'finished' })

    const other = await invited(BOB, 'Second idea')
    await started(other)
    const marks = (await db.select().from(schema.interviewTopic).where(eq(schema.interviewTopic.projectId, other))).map(
      (t) => call('mark_topic', { topic_ref: t.ref, status: 'covered' }),
    )
    script.say(reply([...marks, call('finish_interview', { closing: 'All done, thank you.' })]))
    expect(await bob.client.answer({ id: other, answer: says(1, 'Phone') })).toMatchObject({
      stage: 'finished',
      closing: 'All done, thank you.',
    })
  })

  it('stops calling the model once a project has cost its limit', async () => {
    const id = await invited(BOB)
    await started(id)
    const tight = await callerFor(BOB, { env: { ...env, INTERVIEW_BUDGET_USD: 0.001 } })
    expect(await tight.client.answer({ id, answer: says(1, 'Phone') })).toMatchObject({ stage: 'budget' })
    expect(script.requests).toHaveLength(1)
  })

  it('gives the interviewer the owner’s notes but never the private ones, and the client neither', async () => {
    const id = await invited(BOB)
    const owner = await callerFor(OWNER)
    await owner.owner.addNote({ id, title: 'Email', body: 'Sells sourdough', private: false })
    await owner.owner.addNote({ id, title: 'Budget', body: 'Keep this to myself', private: true })
    await owner.owner.addTopic({ id, text: 'Pickup times' })
    const { view } = await started(id)
    expect(lastSent()).toContain('sourdough')
    expect(lastSent()).toContain('Pickup times')
    expect(lastSent()).not.toContain('myself')
    expect(JSON.stringify(view)).not.toContain('sourdough')
  })

  it('stores the words first, so the page can call them saved', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    const mostly = { question: 1, text: 'Mostly', choice: 'Phone', skipped: false, files: [] }
    expect(await bob.client.save({ id, answer: mostly })).toBe(true)
    const [kept] = await db.select().from(schema.exchange)
    expect(kept).toMatchObject({ draft: 'Mostly', choice: 'Phone', answer: null })
    expect(script.requests).toHaveLength(1)

    script.say(reply([ask('Who answers?')]))
    await bob.client.answer({ id, answer: mostly })
    // A second press: it has its answer, which saving again mustn't touch.
    expect(await bob.client.save({ id, answer: mostly })).toBe(false)
    await expect(bob.client.save({ id, answer: says(1, 'Other') })).rejects.toThrow('already has an answer')
    const [first] = await db.select().from(schema.exchange).orderBy(schema.exchange.number)
    expect(first).toMatchObject({ draft: '', answer: 'Phone\n\nMostly' })

    // Ended in another tab, with a question still unanswered: nothing would ever read it.
    await bob.client.finish({ id })
    expect(await bob.client.save({ id, answer: says(2, 'Too late') })).toBe(false)
  })

  it('won’t save over the words of a turn that is under way', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    await bob.client.save({ id, answer: says(1, 'From the first tab') })
    await db.update(schema.interview).set({ busyUntil: new Date(Date.now() + 60_000) })
    await expect(bob.client.save({ id, answer: says(1, 'From the second') })).rejects.toThrow('Still working')
    const [kept] = await db.select().from(schema.exchange)
    expect(kept).toMatchObject({ draft: 'From the first tab' })
  })

  it('won’t save from a tab that hasn’t seen a file added since', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    const file = { name: 'form.txt', type: 'text/plain' as const, data: Buffer.from('a form').toString('base64') }
    await bob.client.attach({ id, question: 1, file })
    await bob.client.pause({ id, question: 1, draft: 'From the newer tab', choice: '' })
    await expect(bob.client.save({ id, answer: { ...says(1, 'From the older'), files: [] } })).rejects.toThrow(
      'files here have changed',
    )
    const [kept] = await db.select().from(schema.exchange)
    expect(kept).toMatchObject({ draft: 'From the newer tab' })
  })

  it('won’t call words saved on a question that has been replaced', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    await bob.client.pause({ id, question: 1, draft: '' })
    script.say(reply([ask('Where do orders go?')]))
    await bob.client.start({ id })
    await expect(bob.client.save({ id, answer: says(1, 'Left behind') })).rejects.toThrow('moved on')
    const [first] = await db.select().from(schema.exchange).orderBy(schema.exchange.number)
    expect(first).toMatchObject({ draft: '' })
  })

  it('won’t call words saved on a question left from before the owner reopened it', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    await db.update(schema.interview).set({ reopenedAt: new Date(Date.now() + 1000) })
    expect(await bob.client.save({ id, answer: says(1, 'Left behind') })).toBe(false)
    const [first] = await db.select().from(schema.exchange)
    expect(first).toMatchObject({ draft: '' })
  })

  it('won’t call words saved on a question the next visit wouldn’t show', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    // A finish cut short: coming back ends it.
    await db.update(schema.interview).set({ ending: 'stopped' })
    expect(await bob.client.save({ id, answer: says(1, 'Too late') })).toBe(false)
    await db.update(schema.interview).set({ ending: '' })
    // A start cut short after opening its session, before its question.
    const [session] = await sessions()
    await db.insert(schema.interviewSession).values({ ...session!, id: randomUUID(), number: 2 })
    expect(await bob.client.save({ id, answer: says(1, 'Left behind') })).toBe(false)
    const [first] = await db.select().from(schema.exchange)
    expect(first).toMatchObject({ draft: '' })
  })

  it('calls words saved on a question set aside, however long ago it was asked', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    script.say(reply([ask('Who answers?')]))
    await bob.client.answer({ id, answer: { question: 1, text: '', choice: '', skipped: true } })
    await bob.client.pause({ id, question: 2, draft: '' })
    script.say(reply([ask('Where do orders go?')]))
    await bob.client.start({ id })
    await bob.client.keep({ id, question: 3, draft: 'On the newest', choice: '' })
    expect(await bob.client.save({ id, answer: says(1, 'By post') })).toBe(true)
    const rows = await db.select().from(schema.exchange).orderBy(schema.exchange.number)
    expect(rows[0]).toMatchObject({ draft: 'By post', answer: null })
    expect(rows[2]).toMatchObject({ draft: 'On the newest', answer: null })
  })

  it('won’t call words saved in a trial with no money to go on with', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    await db.insert(schema.trial).values({ emailHash: 'x', projectId: id })
    // A dollar is a trial's limit, and well under a project's.
    await db.update(schema.interview).set({ costMicros: 0.99e6 })
    expect(await bob.client.save({ id, answer: says(1, 'Just in time') })).toBe(true)
    await db.update(schema.interview).set({ costMicros: 1e6 })
    expect(await bob.client.save({ id, answer: says(1, 'Too dear') })).toBe(false)
  })

  it('won’t call words saved that reached no question', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    // Stands for the project being deleted between the checks and the write: the update finds nothing.
    await db.execute(sql`create function skip_row() returns trigger language plpgsql as 'begin return null; end'`)
    await db.execute(sql`create trigger gone before update on exchange for each row execute function skip_row()`)
    try {
      expect(await bob.client.save({ id, answer: says(1, 'Nowhere to go') })).toBe(false)
    } finally {
      await db.execute(sql`drop function skip_row cascade`)
    }
  })

  it('keeps each interview to its own client', async () => {
    const id = await invited(BOB)
    await invited(ANN, 'Theatre seats')
    await started(id)
    const ann = await callerFor(ANN)
    await expect(ann.client.interview({ id })).rejects.toThrow('isn’t here')
    await expect(ann.client.answer({ id, answer: says(1, 'Mine now') })).rejects.toThrow('isn’t here')
    await expect(ann.client.pause({ id, question: 1, draft: '' })).rejects.toThrow('isn’t here')
    await expect(ann.client.save({ id, answer: says(1, 'Mine') })).rejects.toThrow('isn’t here')
    await expect(ann.client.finish({ id })).rejects.toThrow('isn’t here')
  })

  it('reads an attached file, and stores it sealed', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    const data = Buffer.from('flour,water,salt').toString('base64')
    const file = { name: 'recipe.csv', type: 'text/csv' as const, data }
    const view = await bob.client.attach({ id, question: 1, file })
    expect(view).toMatchObject({ stage: 'question', files: [{ name: 'recipe.csv' }] })
    const [stored] = await db.select().from(schema.attachment)
    expect(Buffer.from(stored!.sealed, 'base64').toString()).not.toContain('flour')

    script.say(reply([ask('Anything else?')]))
    await bob.client.answer({ id, answer: says(1, 'Here is one') })
    expect(lastSent()).toContain('flour,water,salt')
    const history = await db.select().from(schema.interviewMessage)
    expect(JSON.stringify(history)).not.toContain('flour')
    // Read back the same way on the next turn.
    script.say(reply([ask('And?')]))
    await bob.client.answer({ id, answer: says(2, 'No') })
    const [second, third] = script.requests.slice(-2)
    expect(JSON.stringify(third!.messages.slice(0, second!.messages.length))).toBe(JSON.stringify(second!.messages))
  })

  it('refuses a file that is not what it claims, and lets a file be taken back before sending', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    const data = Buffer.from('hello').toString('base64')
    await expect(
      bob.client.attach({ id, question: 1, file: { name: 'a.pdf', type: 'application/pdf', data } }),
    ).rejects.toThrow('doesn’t look like')
    const view = await bob.client.attach({ id, question: 1, file: { name: 'a.txt', type: 'text/plain', data } })
    const fileId = view.stage === 'question' ? view.files[0]!.id : ''
    expect(await bob.client.removeFile({ id, question: 1, fileId })).toMatchObject({ files: [] })
  })

  it('fills a blank name from the interview without replacing the owner’s', async () => {
    const owner = await callerFor(OWNER)
    const { id } = await owner.owner.createProject({ clientEmail: BOB, name: 'Kept' })
    await owner.owner.invite({ id, fromName: 'Bill' })
    const bob = await callerFor(BOB)
    script.say(reply([call('set_names', { client_name: 'Robert', project_name: 'Other' }), ask('Why?')]))
    expect(await bob.client.start({ id })).toMatchObject({ stage: 'question' })
    expect((await owner.owner.project({ id })).project).toMatchObject({ clientName: 'Robert', name: 'Kept' })
  })

  it('starts over, without the note, when the owner makes a note private', async () => {
    const id = await invited(BOB)
    const owner = await callerFor(OWNER)
    await owner.owner.addNote({ id, title: 'Budget', body: 'Keep this to myself', private: false })
    const { bob } = await started(id)
    expect(lastSent()).toContain('myself')
    const [note] = (await owner.owner.project({ id })).notes
    await owner.owner.setNotePrivate({ id, noteId: note!.id, private: true })
    await owner.owner.addTopic({ id, text: 'Gift cards' })
    script.say(reply([ask('Who answers?')]))
    await bob.client.answer({ id, answer: says(1, 'Phone') })
    expect(await sessions()).toHaveLength(2)
    expect(lastSent()).not.toContain('myself')
    expect(lastSent()).toContain('Gift cards')
  })

  it('will not hand a started interview to another address', async () => {
    const id = await invited(BOB)
    await started(id)
    const owner = await callerFor(OWNER)
    const details = { id, clientName: 'Ann', name: '', about: '' }
    await expect(owner.owner.updateProject({ ...details, clientEmail: ANN })).rejects.toThrow('make a new project')
    await owner.owner.updateProject({ ...details, clientEmail: BOB })
  })

  it('counts a skipped topic out of the client’s progress, until the owner asks for it', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    const all = await db.select().from(schema.interviewTopic)
    const tools = all.find((t) => t.title.startsWith('Other tools'))!
    script.say(reply([call('skip_topic', { topic_ref: tools.ref, reason: 'Nothing to connect' }), ask('Who?')]))
    const view = await bob.client.answer({ id, answer: says(1, 'We use nothing else') })
    expect(view).toMatchObject({ progress: { total: all.length - 1 } })

    const owner = await callerFor(OWNER)
    await owner.owner.addTopic({ id, text: tools.title })
    expect(await bob.client.interview({ id })).toMatchObject({ progress: { total: all.length } })

    // Finishing straight away records it as left open, not as skipped.
    await bob.client.finish({ id })
    const [kept] = await db.select().from(schema.interviewTopic).where(eq(schema.interviewTopic.title, tools.title))
    expect(kept!.status).toBe('open')
    const [reason] = await db.select().from(schema.interviewItem).where(eq(schema.interviewItem.kind, 'skipped'))
    expect(reason!.closed).toBe(true)
  })

  const queued = (...questions: string[]) =>
    reply([
      call('queue_follow_ups', {
        follow_ups: questions.map((question) => ({ topic_ref: 't1', question, missing: 'a gap' })),
      }),
    ])
  const followUps = () => db.select().from(schema.interviewItem).where(eq(schema.interviewItem.kind, 'follow_up'))
  const row = async () => (await db.select().from(schema.interview))[0]!
  const marks = async () =>
    (await db.select().from(schema.interviewTopic)).map((t) =>
      call('mark_topic', { topic_ref: t.ref, status: 'covered' }),
    )
  const done = (more: Record<string, unknown> = {}) => call('finish_interview', { closing: 'All done.', ...more })

  it('reads the interview before it ends, and asks what was missing', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    script.say(reply([...(await marks()), done()]), queued('How is an order cancelled?'))
    script.say(reply([ask('How do you cancel an order?', { recap: ['A few last things'] })]))
    const view = await bob.client.answer({ id, answer: says(1, 'By phone') })
    expect(view).toMatchObject({ stage: 'question', question: 'How do you cancel an order?' })
    // The reviewer starts fresh, with the answer that was just given.
    const reading = script.requests[2]!
    expect(reading.messages).toHaveLength(1)
    expect(reading.once).toBe(true)
    expect(JSON.stringify(reading.messages)).toContain('By phone')
    expect(lastSent()).toContain('How is an order cancelled?')
    expect(await followUps()).toMatchObject([{ closed: false }])
    expect(await row()).toMatchObject({ status: 'open', reviewPasses: 1, reviewedAnswers: 1 })

    // It can't finish with the follow-up still waiting.
    const ref = (await followUps())[0]!.ref
    script.say(reply([done()]), reply([call('close_item', { item_ref: ref }), done()]), queued())
    expect(await bob.client.answer({ id, answer: says(2, 'They ring') })).toMatchObject({ stage: 'finished' })
    expect(await row()).toMatchObject({ reviewPasses: 2, reviewedAnswers: 2 })
  })

  it('stops reading after three passes', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    await db.update(schema.interview).set({ reviewPasses: 3 })
    script.say(reply([...(await marks()), done()]))
    expect(await bob.client.answer({ id, answer: says(1, 'Phone') })).toMatchObject({ stage: 'finished' })
    expect(script.requests).toHaveLength(2)
  })

  it('still finishes when the reviewer fails', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    script.say(reply([...(await marks()), done()]), new Error('overloaded'))
    expect(await bob.client.answer({ id, answer: says(1, 'Phone') })).toMatchObject({ stage: 'finished' })
    expect(await row()).toMatchObject({ reviewPasses: 0 })
  })

  it('leaves follow-ups as open questions when the client wants to stop', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    script.say(reply([...(await marks()), done()]), queued('How is an order cancelled?'), reply([ask('And?')]))
    await bob.client.answer({ id, answer: says(1, 'Phone') })
    script.say(reply([done({ client_asked_to_stop: true })]))
    expect(await bob.client.answer({ id, answer: says(2, 'I need to stop') })).toMatchObject({ stage: 'finished' })
    expect(script.requests).toHaveLength(5)
    expect(await followUps()).toEqual([])
    const open = await db.select().from(schema.interviewItem).where(eq(schema.interviewItem.kind, 'question'))
    expect(open).toMatchObject([{ closed: false, text: 'How is an order cancelled? (Missing: a gap)' }])
  })

  it('leaves follow-ups as open questions when the client presses done', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    script.say(reply([...(await marks()), done()]), queued('How is an order cancelled?'), reply([ask('And?')]))
    await bob.client.answer({ id, answer: says(1, 'Phone') })
    await bob.client.finish({ id })
    expect(await followUps()).toEqual([])
    const open = await db.select().from(schema.interviewItem).where(eq(schema.interviewItem.kind, 'question'))
    expect(open).toMatchObject([{ closed: false }])
  })

  it('reads between sessions once there is enough that is new, keeping the last pass for the end', async () => {
    const id = await invited(BOB)
    const { bob } = await started(id)
    let number = 1
    const talk = async (times: number) => {
      for (let i = 0; i < times; i++) {
        script.say(reply([ask('Next?')]))
        await bob.client.answer({ id, answer: says(number, `Answer ${number}`) })
        number++
      }
    }
    const comeBack = async (...before: Parameters<typeof script.say>) => {
      await bob.client.pause({ id, question: number, draft: '' })
      const sent = script.requests.length
      script.say(...before, reply([ask('Back?')]))
      await bob.client.start({ id })
      number++
      return script.requests.length - sent
    }

    await talk(2)
    expect(await comeBack()).toBe(1)
    await talk(4)
    expect(await comeBack(queued('How is an order cancelled?'))).toBe(2)
    // The new session's brief carries what the reviewer asked for.
    expect(lastSent()).toContain('How is an order cancelled?')
    expect(await row()).toMatchObject({ reviewPasses: 1, reviewedAnswers: 6 })
    await talk(6)
    expect(await comeBack(queued())).toBe(2)
    await talk(6)
    expect(await comeBack()).toBe(1)
    expect(await row()).toMatchObject({ reviewPasses: 2 })
  })

  it('keeps private notes from the reviewer too', async () => {
    const id = await invited(BOB)
    const owner = await callerFor(OWNER)
    await owner.owner.addNote({ id, title: 'Email', body: 'Sells sourdough', private: false })
    await owner.owner.addNote({ id, title: 'Budget', body: 'Keep this to myself', private: true })
    const { bob } = await started(id)
    script.say(reply([...(await marks()), done()]), queued())
    await bob.client.answer({ id, answer: says(1, 'Phone') })
    expect(lastSent()).toContain('sourdough')
    expect(lastSent()).not.toContain('myself')
  })
})
