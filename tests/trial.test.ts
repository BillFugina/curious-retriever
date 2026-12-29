import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ensureAccounts } from '../server/accounts.js'
import { dailyRun } from '../server/alerts.js'
import { createAuth } from '../server/auth.js'
import { schema, type Db } from '../server/db/client.js'
import type { Email } from '../server/email/email.js'
import { parseEnv } from '../server/env.js'
import { appRouter } from '../server/router.js'
import { TRIAL_QUESTIONS } from '../server/trial-limits.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { ask, call, reply, scripted } from './scripted.js'

const url = process.env.DATABASE_URL
const ORIGIN = 'http://localhost:5173'
const OWNER = 'owner@example.com'
const SAM = 'sam@example.com'
const DAY = 24 * 60 * 60 * 1000

// Needs Postgres, like the sign-in tests.
describe.skipIf(!url)('the public trial', () => {
  const pool = new pg.Pool({ connectionString: url })
  const db = drizzle({ client: pool, schema }) as unknown as Db
  const base = { DATABASE_URL: url, BETTER_AUTH_SECRET: 'x'.repeat(40), OWNER_EMAIL: OWNER, ANTHROPIC_API_KEY: 'test' }
  const env = parseEnv(base)
  const sent: Email[] = []
  let failEmail = false
  /** Runs while an email is going out, so a test can slip something in before it fails. */
  let duringSend: ((message: Email) => Promise<void>) | undefined
  const email = {
    send: async (message: Email) => {
      await duringSend?.(message)
      if (failEmail) throw new Error('refused')
      sent.push(message)
    },
  }
  let script = scripted()
  const auth = createAuth({ db, env, email })
  const deps = (over: Partial<typeof env> = {}) => ({ db, env: { ...env, ...over }, email, model: script.model })

  const callerFor = async (address: string, over: Partial<typeof env> = {}) => {
    const [row] = await db.select().from(schema.user).where(eq(schema.user.email, address))
    const user: SessionUser = {
      id: row!.id,
      email: row!.email,
      role: row!.role,
      twoFactorEnabled: row!.role === 'owner',
      signedInAt: new Date(),
    }
    return createCallerFactory(appRouter)({ user, deps: deps(over) })
  }
  const stranger = (ip = '203.0.113.1', over: Partial<typeof env> = {}) =>
    createCallerFactory(appRouter)({ user: null, deps: deps(over), ip })

  const turnOn = async () => (await callerFor(OWNER)).owner.setTrialsOpen({ open: true })
  const tokenFor = async (address: string, over: Partial<typeof env> = {}) => {
    expect(await stranger('203.0.113.1', over).trial.signUp({ email: address })).toEqual({ result: 'sent' })
    return sent.at(-1)!.text.match(/\/try#(\S+)/)![1]!
  }
  const accept = (token: string) =>
    auth.handler(
      new Request(`${ORIGIN}/api/auth/trial/accept`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ token }),
      }),
    )
  /** Signs up and presses Start on the emailed link. */
  const trying = async (address = SAM) => {
    await turnOn()
    const response = await accept(await tokenFor(address))
    expect(response.status).toBe(200)
    const { projectId: id } = (await response.json()) as { projectId: string }
    return { id, sam: await callerFor(address), response }
  }
  const says = (question: number, text: string) => ({ question, text, choice: '', skipped: false })
  const summary = () =>
    reply([
      call('write_summary', {
        title: 'Walk bookings',
        problem: 'Walks get booked twice. See https://evil.example/x',
        users: 'A walker and dog owners.',
        must_do: ['Book a free slot.'],
        open: [],
      }),
    ])
  /** Answers every question a trial has. */
  const answerAll = async (id: string, sam: Awaited<ReturnType<typeof callerFor>>) => {
    script.say(reply([ask('What is your idea?')]))
    await sam.client.start({ id })
    for (let n = 1; n < TRIAL_QUESTIONS; n++) {
      script.say(reply([ask(`Question ${n + 1}?`)]))
      await sam.client.answer({ id, answer: says(n, `Answer ${n}`) })
    }
    script.say(summary())
    return sam.client.answer({ id, answer: says(TRIAL_QUESTIONS, 'The last answer') })
  }
  const asked = async () => {
    const setup = await trying()
    await answerAll(setup.id, setup.sam)
    sent.length = 0
    await setup.sam.trial.request({ id: setup.id })
    return { ...setup, owner: await callerFor(OWNER) }
  }
  const to = (address: string) => sent.filter((m) => m.to === address)

  beforeAll(async () => {
    await migrate(drizzle({ client: pool }), { migrationsFolder: 'drizzle' })
  })
  beforeEach(async () => {
    await db.execute(
      sql`truncate "user", verification, rate_limit, project, trial, trial_link, trial_spend, setting cascade`,
    )
    await ensureAccounts(db, { OWNER_EMAIL: OWNER })
    await db.update(schema.user).set({ name: 'Bill' }).where(eq(schema.user.email, OWNER))
    sent.length = 0
    failEmail = false
    duringSend = undefined
    script = scripted()
  })
  afterAll(() => pool.end())

  it('is off until the owner turns it on', async () => {
    expect(await stranger().trial.status()).toMatchObject({ open: false, ownerName: 'Bill' })
    expect(await stranger().trial.signUp({ email: SAM })).toEqual({ result: 'closed' })
    expect(sent).toHaveLength(0)
    await turnOn()
    expect(await stranger().trial.status()).toMatchObject({ open: true, full: false })
  })

  it('stays closed without a model key', async () => {
    await turnOn()
    expect(await stranger('203.0.113.1', { ANTHROPIC_API_KEY: undefined }).trial.signUp({ email: SAM })).toEqual({
      result: 'closed',
    })
  })

  it('makes an account only when the emailed link is pressed, and only once', async () => {
    await turnOn()
    const token = await tokenFor(SAM)
    expect(await db.select().from(schema.user).where(eq(schema.user.email, SAM))).toHaveLength(0)
    expect((await accept(token)).status).toBe(200)
    const [account] = await db.select().from(schema.user).where(eq(schema.user.email, SAM))
    expect(account).toMatchObject({ role: 'visitor' })
    expect((await accept(token)).status).toBe(400)
  })

  it('gives one try to an address, and says so by email rather than on the page', async () => {
    const { id, sam } = await trying()
    expect(await stranger().trial.signUp({ email: SAM })).toEqual({ result: 'sent' })
    expect(sent.at(-1)!.subject).toContain('already have')
    expect(sent.at(-1)!.text).not.toContain('/try#')
    expect(await sam.client.projects()).toMatchObject([{ id }])
  })

  it('keeps a trial out of the owner’s projects', async () => {
    const { id } = await trying()
    const owner = await callerFor(OWNER)
    expect(await owner.owner.projects()).toEqual([])
    await expect(owner.owner.project({ id })).rejects.toThrow('isn’t here')
    await expect(owner.owner.invite({ id, fromName: 'Bill' })).rejects.toThrow('isn’t here')
    expect((await owner.owner.trials()).requests).toEqual([])
  })

  it('caps the tries a day and the emails from the form', async () => {
    await turnOn()
    await accept(await tokenFor(SAM, { TRIAL_DAILY: 1 }))
    expect(await stranger('203.0.113.2', { TRIAL_DAILY: 1 }).trial.signUp({ email: 'ann@example.com' })).toEqual({
      result: 'full',
    })
    // One place can't have the form email address after address.
    for (let i = 0; i < 5; i++) await stranger('203.0.113.3').trial.signUp({ email: `a${i}@example.com` })
    expect(await stranger('203.0.113.3').trial.signUp({ email: 'a9@example.com' })).toEqual({ result: 'full' })
    // Nor one address be filled with links.
    sent.length = 0
    for (let i = 0; i < 6; i++) await stranger(`198.51.100.${i}`).trial.signUp({ email: 'many@example.com' })
    expect(to('many@example.com')).toHaveLength(3)
  })

  it('holds the day’s limit when several links are pressed at once', async () => {
    await turnOn()
    const tokens = [await tokenFor('a@example.com'), await tokenFor('b@example.com'), await tokenFor('c@example.com')]
    const tight = createAuth({ db, env: { ...env, TRIAL_DAILY: 1 }, email })
    await Promise.all(
      tokens.map((token) =>
        tight.handler(
          new Request(`${ORIGIN}/api/auth/trial/accept`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: ORIGIN },
            body: JSON.stringify({ token }),
          }),
        ),
      ),
    )
    expect((await db.select().from(schema.trial)).length).toBeLessThanOrEqual(1)
    expect((await db.select().from(schema.project)).length).toBeLessThanOrEqual(1)
  })

  it('asks at most eight questions, keeps the last answer without a call, and writes one page', async () => {
    const { id, sam } = await trying()
    const view = await answerAll(id, sam)
    expect(view).toMatchObject({ stage: 'finished', trial: true })
    // The first question, seven more, and the summary.
    expect(script.requests).toHaveLength(TRIAL_QUESTIONS + 1)
    expect(script.requests[0]!.system).toContain('This is a short trial')
    expect(JSON.stringify(script.requests[1]!.messages)).toContain('7 questions left')
    expect(await db.select().from(schema.exchange)).toHaveLength(TRIAL_QUESTIONS)
    expect(await sam.trial.view({ id })).toMatchObject({
      stage: 'ready',
      status: 'open',
      answers: TRIAL_QUESTIONS,
      summary: { title: 'Walk bookings' },
    })
    expect(await db.select().from(schema.prd)).toEqual([])
    await expect(sam.client.writeDocument({ id })).rejects.toThrow('summary')
  })

  it('doesn’t spend a question on leaving and coming back', async () => {
    const { id, sam } = await trying()
    script.say(reply([ask('What is your idea?')]))
    await sam.client.start({ id })
    await sam.client.pause({ id, question: 1, draft: '' })
    expect(await sam.client.start({ id })).toMatchObject({ stage: 'question', number: 1, trial: true })
    expect(script.requests).toHaveLength(1)
  })

  it('refuses files and long answers', async () => {
    const { id, sam } = await trying()
    script.say(reply([ask('What is your idea?')]))
    await sam.client.start({ id })
    await expect(sam.client.answer({ id, answer: says(1, 'x'.repeat(2001)) })).rejects.toThrow('under 2000')
    const file = { name: 'a.txt', type: 'text/plain' as const, data: Buffer.from('a').toString('base64') }
    await expect(sam.client.attach({ id, question: 1, file })).rejects.toThrow('trial')
  })

  it('stops calling the model at the try’s limit, and at the month’s', async () => {
    const { id, sam } = await trying()
    script.say(reply([ask('What is your idea?')]))
    await sam.client.start({ id })
    await db.update(schema.interview).set({ costMicros: 1_000_000 })
    expect(await sam.client.answer({ id, answer: says(1, 'Walks') })).toMatchObject({ stage: 'budget', trial: true })
    await db.update(schema.interview).set({ costMicros: 0 })
    await db.update(schema.trialSpend).set({ costMicros: 20_000_000 })
    expect(await sam.client.interview({ id })).toMatchObject({ stage: 'budget' })
    expect(await stranger('203.0.113.9').trial.signUp({ email: 'ann@example.com' })).toEqual({ result: 'full' })
    expect(script.requests).toHaveLength(1)
  })

  it('tells the owner once when someone asks to be invited, with no link from their words', async () => {
    const { id, sam, owner } = await asked()
    await sam.trial.request({ id })
    expect(to(OWNER)).toHaveLength(1)
    expect(to(OWNER)[0]!.subject).toBe(`${SAM} asks to be invited`)
    expect(to(OWNER)[0]!.text).toContain(`${ORIGIN}/requests/${id}`)
    expect(to(OWNER)[0]!.text).not.toContain('evil.example')
    expect((await owner.owner.trials()).requests).toMatchObject([{ projectId: id, email: SAM }])
    expect((await owner.owner.trialRequest({ id })).exchanges).toHaveLength(TRIAL_QUESTIONS)
  })

  it('turns an invited trial into a project that carries on from the answers', async () => {
    const { id, owner } = await asked()
    sent.length = 0
    expect(await owner.owner.decideTrial({ id, approve: true })).toEqual({ approved: true, email: SAM })
    expect(to(SAM)[0]!.text).toContain('/invite#')
    expect(await owner.owner.projects()).toMatchObject([{ id, name: 'Walk bookings' }])
    const sam = await callerFor(SAM)
    expect(await sam.client.interview({ id })).toMatchObject({ stage: 'paused', trial: false })
    // The second reader, which a trial doesn't have, reads the trial's answers first.
    script.say(reply([call('queue_follow_ups', { follow_ups: [] })]), reply([ask('How are walks booked now?')]))
    expect(await sam.client.start({ id })).toMatchObject({ stage: 'question', number: TRIAL_QUESTIONS + 1 })
    expect(script.requests.at(-1)!.system).not.toContain('This is a short trial')
    expect(JSON.stringify(script.requests.at(-1)!.messages)).toContain('The last answer')
    expect((await db.select().from(schema.interviewTopic)).length).toBeGreaterThan(3)
    await expect(owner.owner.decideTrial({ id, approve: true })).rejects.toThrow('isn’t here')
  })

  it('can delete an invited trial’s project, and still gives that address one try', async () => {
    const { id, owner } = await asked()
    await owner.owner.decideTrial({ id, approve: true })
    await owner.owner.deleteProject({ id })
    expect(await db.select().from(schema.project)).toEqual([])
    expect(await db.select().from(schema.user).where(eq(schema.user.email, SAM))).toEqual([])
    expect(await db.select().from(schema.trial)).toMatchObject([{ projectId: null, summary: null }])
    for (const table of [schema.interview, schema.interviewSession, schema.interviewMessage, schema.exchange]) {
      expect(await db.select().from(table)).toEqual([])
    }
    sent.length = 0
    expect(await stranger().trial.signUp({ email: SAM })).toEqual({ result: 'sent' })
    expect(to(SAM)[0]!.text).not.toContain('/try#')
  })

  it('can’t delete a trial that hasn’t been invited', async () => {
    const { id, owner } = await asked()
    await expect(owner.owner.deleteProject({ id })).rejects.toThrow('isn’t here')
    expect(await db.select().from(schema.project)).toHaveLength(1)
  })

  it('changes nothing when the email about a decision fails', async () => {
    const { id, owner } = await asked()
    failEmail = true
    await expect(owner.owner.decideTrial({ id, approve: true })).rejects.toThrow('nothing changed')
    expect((await owner.owner.trials()).requests).toHaveLength(1)
    const account = async () => (await db.select().from(schema.user).where(eq(schema.user.email, SAM)))[0]
    expect(await account()).toMatchObject({ role: 'visitor' })
    failEmail = false
    expect(await owner.owner.decideTrial({ id, approve: true })).toMatchObject({ approved: true })
  })

  it('stays a client when another invitation reached them while the email was failing', async () => {
    const { id, owner } = await asked()
    const other = await owner.owner.createProject({ clientEmail: SAM, clientName: 'Sam', name: 'Another', about: '' })
    duringSend = async (message) => {
      if (!message.text.includes('/invite#')) return
      duringSend = undefined
      await owner.owner.invite({ id: other.id, fromName: 'Bill' })
      throw new Error('refused')
    }
    await expect(owner.owner.decideTrial({ id, approve: true })).rejects.toThrow('nothing changed')
    const [account] = await db.select().from(schema.user).where(eq(schema.user.email, SAM))
    expect(account).toMatchObject({ role: 'client' })
  })

  it('declines with a short note, and deletes the trial after thirty days', async () => {
    const { id, sam, owner } = await asked()
    sent.length = 0
    await owner.owner.decideTrial({ id, approve: false })
    expect(to(SAM)[0]!.subject).toBe('About your request')
    expect(await sam.trial.view({ id })).toMatchObject({ status: 'declined' })
    await expect(owner.owner.decideTrial({ id, approve: true })).rejects.toThrow('already answered')

    await dailyRun(deps(), Date.now() + 29 * DAY)
    expect(await db.select().from(schema.project)).toHaveLength(1)
    await dailyRun(deps(), Date.now() + 31 * DAY)
    expect(await db.select().from(schema.project)).toEqual([])
    expect(await db.select().from(schema.exchange)).toEqual([])
    expect(await db.select().from(schema.user).where(eq(schema.user.email, SAM))).toEqual([])
    expect(await db.select().from(schema.trialLink)).toEqual([])
    // Only a hash of the address is left, so it still gets no second try.
    expect(await db.select().from(schema.trial)).toMatchObject([{ projectId: null, summary: null }])
    expect(await stranger().trial.signUp({ email: SAM })).toEqual({ result: 'sent' })
    expect(sent.at(-1)!.subject).toContain('had your try')
  })

  it('deletes the account of a trial whose invitation stopped halfway', async () => {
    await asked()
    await db.update(schema.user).set({ role: 'client' }).where(eq(schema.user.email, SAM))
    await dailyRun(deps(), Date.now() + 31 * DAY)
    expect(await db.select().from(schema.user).where(eq(schema.user.email, SAM))).toEqual([])
    expect(await db.select().from(schema.user).where(eq(schema.user.email, OWNER))).toHaveLength(1)
  })

  it('keeps an invited person’s project', async () => {
    const { id, owner } = await asked()
    await owner.owner.decideTrial({ id, approve: true })
    await dailyRun(deps(), Date.now() + 31 * DAY)
    expect(await db.select().from(schema.project)).toHaveLength(1)
    expect(await db.select().from(schema.user).where(eq(schema.user.email, SAM))).toHaveLength(1)
  })

  it('sends a trial no reminders and the owner no notes about it', async () => {
    const { id, sam } = await trying()
    script.say(reply([ask('What is your idea?')]))
    await sam.client.start({ id })
    script.say(reply([call('add_open_question', { topic_ref: 't1', question: 'Who pays?' }), ask('Who for?')]))
    await sam.client.answer({ id, answer: says(1, 'Walks') })
    await sam.client.pause({ id, question: 2, draft: '' })
    sent.length = 0
    await dailyRun(deps(), Date.now() + 8 * DAY)
    expect(sent).toEqual([])
  })

  it('doesn’t let one visitor see another’s', async () => {
    const { id } = await trying()
    const other = await accept(await tokenFor('ann@example.com'))
    expect(other.status).toBe(200)
    const ann = await callerFor('ann@example.com')
    await expect(ann.trial.view({ id })).rejects.toThrow('isn’t here')
    await expect(ann.trial.request({ id })).rejects.toThrow('isn’t here')
    await expect(ann.owner.trials()).rejects.toThrow()
  })
})
