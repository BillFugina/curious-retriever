import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ensureAccounts } from '../server/accounts.js'
import { ITEM_LIMIT } from '../server/agent/state.js'
import { schema, type Db } from '../server/db/client.js'
import type { Email } from '../server/email/email.js'
import { parseEnv } from '../server/env.js'
import { appRouter } from '../server/router.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { ask, call, reply, scripted } from './scripted.js'

const url = process.env.DATABASE_URL
const OWNER = 'owner@example.com'
const BOB = 'bob@example.com'

// Needs Postgres, like the sign-in tests.
describe.skipIf(!url)('the owner’s view of an interview', () => {
  const pool = new pg.Pool({ connectionString: url })
  const db = drizzle({ client: pool, schema }) as unknown as Db
  const env = parseEnv({ DATABASE_URL: url, BETTER_AUTH_SECRET: 'x'.repeat(40), OWNER_EMAIL: OWNER })
  const email = { send: async (_: Email) => {} }
  let script = scripted()

  const callerFor = async (address: string) => {
    const [row] = await db.select().from(schema.user).where(eq(schema.user.email, address))
    const user: SessionUser = {
      id: row!.id,
      email: row!.email,
      role: row!.role,
      twoFactorEnabled: row!.role === 'owner',
      signedInAt: new Date(),
    }
    return createCallerFactory(appRouter)({ user, deps: { db, env, email, model: script.model } })
  }

  const invited = async () => {
    const owner = await callerFor(OWNER)
    const { id } = await owner.owner.createProject({ clientEmail: BOB, name: 'Bakery orders', clientName: 'Bob' })
    await owner.owner.invite({ id, fromName: 'Bill' })
    return { id, owner, bob: await callerFor(BOB) }
  }
  type Setup = Awaited<ReturnType<typeof invited>>
  const start = async ({ id, bob }: Setup, question = 'How do orders arrive?') => {
    script.say(reply([ask(question)]))
    await bob.client.start({ id })
  }
  const answer = ({ id, bob }: Setup, question: number, text: string) =>
    bob.client.answer({ id, answer: { question, text, choice: '', skipped: false } })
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

  it('lists the topics to come before the client starts', async () => {
    const { id, owner } = await invited()
    await owner.owner.addTopic({ id, text: 'Pickup times' })
    const view = await owner.owner.interview({ id })
    expect(view).toMatchObject({ stage: 'none', answered: 0, done: 0, total: 13, lastAnsweredAt: null, waiting: [] })
    expect(view.topics[0]).toMatchObject({ title: 'Pickup times', status: 'todo', yours: true })
  })

  it('shows what was learned, what to sort out and where things stand', async () => {
    const setup = await invited()
    await start(setup)
    script.say(
      reply([
        call('record_answer', { topic_ref: 't1', summary: 'By phone' }),
        call('add_open_question', { topic_ref: 't1', question: 'Who covers holidays?' }),
        call('flag_conflict', { topic_ref: 't2', description: '40 loaves or 60?' }),
        call('mark_topic', { topic_ref: 't1', status: 'covered' }),
        ask('Who answers?', { topic_ref: 't2' }),
      ]),
    )
    await answer(setup, 1, 'By phone')
    const view = await setup.owner.owner.interview({ id: setup.id })
    expect(view).toMatchObject({ stage: 'open', answered: 1, sessions: 1, done: 1, currentRef: 't2' })
    expect(view.lastAnsweredAt).toBeInstanceOf(Date)
    expect(view.toSortOut.map((i) => [i.kind, i.text])).toEqual([
      ['conflict', '40 loaves or 60?'],
      ['question', 'Who covers holidays?'],
    ])
    expect(view.topics[0]!.records.map((r) => r.kind)).toEqual(['answer', 'question'])
  })

  it('opens a new session to ask the owner’s question, and keeps it listed until it is closed', async () => {
    const setup = await invited()
    const { id, owner } = setup
    await start(setup)
    const added = await owner.owner.addQuestion({ id, text: 'Can an order be changed?' })
    expect(added.waiting).toMatchObject([{ text: 'Can an order be changed?' }])
    expect(script.requests).toHaveLength(1)

    script.say(reply([ask('Can customers change an order?')]))
    await answer(setup, 1, 'By phone')
    expect(await sessions()).toHaveLength(2)
    expect(lastSent()).toContain('Can an order be changed?')
    expect(lastSent()).toContain('f1 is a follow_up item just added')
    expect((await owner.owner.interview({ id })).waiting).toHaveLength(1)

    // The next answer stays in that session, and closing the follow-up takes the question off the list.
    script.say(reply([call('close_item', { item_ref: 'f1' }), ask('Anything else?')]))
    await answer(setup, 2, 'Yes, until 4')
    expect(await sessions()).toHaveLength(2)
    expect((await owner.owner.interview({ id })).waiting).toEqual([])
  })

  /** Everything covered, so the interviewer may finish. */
  const wrapUp = async (stopped = false) => {
    const topics = await db.select().from(schema.interviewTopic)
    return [
      ...topics.map((t) => call('mark_topic', { topic_ref: t.ref, status: 'covered' })),
      call('finish_interview', { closing: 'All done.', client_asked_to_stop: stopped }),
    ]
  }
  /** Runs `meanwhile` while the model is writing its next reply. */
  const during = (meanwhile: () => Promise<unknown>) => {
    const { respond } = script.model
    script.model.respond = async (request) => {
      script.model.respond = respond
      await meanwhile()
      return respond(request)
    }
  }

  it('stays open for a question added while the last turn was running', async () => {
    const setup = await invited()
    const { id, owner, bob } = setup
    await start(setup)
    script.say(reply(await wrapUp()), reply([call('queue_follow_ups', { follow_ups: [] })]))
    during(() => owner.owner.addQuestion({ id, text: 'Do cafes pay monthly?' }))
    expect(await answer(setup, 1, 'That is all')).toMatchObject({ stage: 'paused' })
    expect((await owner.owner.interview({ id })).waiting).toHaveLength(1)

    script.say(reply([ask('Do the cafes pay monthly?')]))
    expect(await bob.client.start({ id })).toMatchObject({ stage: 'question' })
    expect(lastSent()).toContain('Do cafes pay monthly?')
  })

  it('still ends for a client who asked to stop, and keeps that question on record', async () => {
    const setup = await invited()
    const { id, owner } = setup
    await start(setup)
    script.say(reply(await wrapUp(true)))
    during(() => owner.owner.addQuestion({ id, text: 'Do cafes pay monthly?' }))
    expect(await answer(setup, 1, 'I want to stop')).toMatchObject({ stage: 'finished' })
    const view = await owner.owner.interview({ id })
    expect(view.waiting).toEqual([])
    expect(view.toSortOut).toMatchObject([{ kind: 'question', text: 'Do cafes pay monthly?' }])
  })

  it('takes a question even when the records are full', async () => {
    const setup = await invited()
    const { id, owner } = setup
    await start(setup)
    await db.insert(schema.interviewItem).values(
      Array.from({ length: ITEM_LIMIT }, (_, i) => ({
        projectId: id,
        ref: `f${i + 1}`,
        position: i,
        topicRef: 't1',
        kind: 'answer' as const,
        text: 'x',
      })),
    )
    await owner.owner.addQuestion({ id, text: 'Do cafes pay monthly?' })
    script.say(reply([ask('Do the cafes pay monthly?')]))
    await answer(setup, 1, 'By phone')
    expect(lastSent()).toContain('Do cafes pay monthly?')
  })

  it('takes a question added before the start into the first session', async () => {
    const setup = await invited()
    await setup.owner.owner.addQuestion({ id: setup.id, text: 'Do cafes pay monthly?', topic: 'Privacy and security' })
    await start(setup)
    expect(lastSent()).toContain('Do cafes pay monthly?')
    expect(lastSent()).not.toContain('just added')
    const [item] = await db.select().from(schema.interviewItem)
    const [topic] = await db
      .select()
      .from(schema.interviewTopic)
      .where(eq(schema.interviewTopic.title, 'Privacy and security'))
    expect(item).toMatchObject({ kind: 'follow_up', topicRef: topic!.ref, closed: false })
  })

  it('takes a question back, even once the interview has it', async () => {
    const setup = await invited()
    const { id, owner } = setup
    await owner.owner.addQuestion({ id, text: 'Do cafes pay monthly?' })
    await start(setup)
    const [waiting] = (await owner.owner.interview({ id })).waiting
    expect((await owner.owner.removeQuestion({ id, questionId: waiting!.id })).waiting).toEqual([])
    expect(await db.select().from(schema.interviewItem)).toMatchObject([{ closed: true }])

    script.say(reply([ask('Who answers?')]))
    await answer(setup, 1, 'By phone')
    expect(await sessions()).toHaveLength(2)
    expect(lastSent()).not.toContain('Do cafes pay monthly?')
  })

  it('leaves unasked questions on record when the client stops', async () => {
    const setup = await invited()
    const { id, owner, bob } = setup
    await start(setup)
    await owner.owner.addQuestion({ id, text: 'Do cafes pay monthly?' })
    await bob.client.finish({ id })
    const view = await owner.owner.interview({ id })
    expect(view).toMatchObject({ stage: 'finished', currentRef: '', waiting: [] })
    expect(view.toSortOut).toMatchObject([{ kind: 'question', text: 'Do cafes pay monthly?' }])
  })

  it('gives the transcript and sent files, and nothing still unsent', async () => {
    const setup = await invited()
    const { id, owner, bob } = setup
    await start(setup)
    const data = Buffer.from('item,price').toString('base64')
    await bob.client.attach({ id, question: 1, file: { name: 'slip.csv', type: 'text/csv', data } })
    script.say(reply([ask('Who answers?')]))
    await answer(setup, 1, 'Here is a blank slip')
    await bob.client.attach({ id, question: 2, file: { name: 'unsent.csv', type: 'text/csv', data } })
    await bob.client.pause({ id, question: 2, draft: 'half a thought' })

    const transcript = await owner.owner.transcript({ id })
    expect(transcript.answered).toBe(1)
    expect(transcript.sessions).toMatchObject([{ number: 1 }])
    const [current, first] = transcript.sessions[0]!.exchanges
    expect(current).toMatchObject({ question: 'Who answers?', answer: null, files: [] })
    expect(first).toMatchObject({ answer: 'Here is a blank slip', files: [{ name: 'slip.csv' }] })
    expect(JSON.stringify(transcript)).not.toContain('half a thought')

    const file = await owner.owner.file({ id, fileId: first!.files[0]!.id })
    expect(file).toEqual({ name: 'slip.csv', type: 'text/csv', data })
    const [unsent] = await db.select().from(schema.attachment).where(eq(schema.attachment.name, 'unsent.csv'))
    await expect(owner.owner.file({ id, fileId: unsent!.id })).rejects.toThrow('isn’t here')
  })

  it('is the owner’s alone', async () => {
    const { id, bob } = await invited()
    await expect(bob.owner.interview({ id })).rejects.toThrow()
    await expect(bob.owner.transcript({ id })).rejects.toThrow()
    await expect(bob.owner.addQuestion({ id, text: 'Hello?' })).rejects.toThrow()
  })
})
