import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ensureAccounts } from '../server/accounts.js'
import { dailyRun } from '../server/alerts.js'
import { schema, type Db } from '../server/db/client.js'
import { EmailRefused, type Email } from '../server/email/email.js'
import { parseEnv } from '../server/env.js'
import { hashToken } from '../server/invitations.js'
import { PART_KEYS } from '../server/parts.js'
import { appRouter } from '../server/router.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { ask, call, reply, scripted } from './scripted.js'

const url = process.env.DATABASE_URL
const OWNER = 'owner@example.com'
const BOB = 'bob@example.com'
const DAY = 24 * 60 * 60 * 1000

// Needs Postgres, like the sign-in tests.
describe.skipIf(!url)('alerts', () => {
  const pool = new pg.Pool({ connectionString: url })
  const db = drizzle({ client: pool, schema }) as unknown as Db
  const env = parseEnv({ DATABASE_URL: url, BETTER_AUTH_SECRET: 'x'.repeat(40), OWNER_EMAIL: OWNER })
  const sent: Email[] = []
  let failWith: Error | null = null
  const email = {
    send: async (message: Email) => {
      if (failWith) throw failWith
      sent.push(message)
    },
  }
  let script = scripted()
  const deps = () => ({ db, env, email, model: script.model })
  const run = (daysLater: number) => dailyRun(deps(), Date.now() + daysLater * DAY + 60_000)

  const callerFor = async (address: string) => {
    const [row] = await db.select().from(schema.user).where(eq(schema.user.email, address))
    const user: SessionUser = {
      id: row!.id,
      email: row!.email,
      role: row!.role,
      twoFactorEnabled: row!.role === 'owner',
      signedInAt: new Date(),
    }
    return createCallerFactory(appRouter)({ user, deps: deps() })
  }

  const invited = async () => {
    const owner = await callerFor(OWNER)
    const { id } = await owner.owner.createProject({ clientEmail: BOB, name: 'Bakery', clientName: 'Bob' })
    await owner.owner.invite({ id, fromName: 'Bill' })
    sent.length = 0
    return { id, owner, bob: await callerFor(BOB) }
  }

  /** Bob answers one question, which leaves a disagreement and an open question. */
  const interviewing = async () => {
    const setup = await invited()
    const { id, bob } = setup
    script.say(reply([ask('How do orders arrive?')]))
    await bob.client.start({ id })
    script.say(
      reply([
        call('flag_conflict', { topic_ref: 't1', description: '40 loaves or 60? See https://evil.example/x' }),
        call('add_open_question', { topic_ref: 't1', question: 'Who covers holidays?' }),
        ask('Who answers?'),
      ]),
    )
    await bob.client.answer({ id, answer: { question: 1, text: 'By phone', choice: '', skipped: false } })
    return setup
  }

  const written = () =>
    reply([call('write_document', Object.fromEntries(PART_KEYS.map((key) => [key, [{ label: '', text: key }]])))])

  const to = (address: string) => sent.filter((m) => m.to === address)

  beforeAll(async () => {
    await migrate(drizzle({ client: pool }), { migrationsFolder: 'drizzle' })
  })
  beforeEach(async () => {
    await db.execute(sql`truncate "user", verification, rate_limit, project cascade`)
    await ensureAccounts(db, { OWNER_EMAIL: OWNER })
    script = scripted()
    sent.length = 0
    failWith = null
  })
  afterAll(() => pool.end())

  it('tells the owner what to answer when the client stops, each thing once', async () => {
    const { id, bob } = await interviewing()
    expect(sent).toEqual([])
    await bob.client.pause({ id, question: 2, draft: '' })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ to: OWNER, subject: 'Bakery: 2 things for you to answer' })
    expect(sent[0]!.text).toContain('Who covers holidays?')
    expect(sent[0]!.text).toContain('[link removed]')
    expect(sent[0]!.text).not.toContain('evil.example')
    expect(sent[0]!.text).toContain(`/projects/${id}`)
    await bob.client.pause({ id, question: 2, draft: '' })
    await run(0)
    expect(sent).toHaveLength(1)
  })

  it('catches a client who just walked away, after a few hours', async () => {
    await interviewing()
    await dailyRun(deps(), Date.now() + 60_000)
    expect(sent).toEqual([])
    await dailyRun(deps(), Date.now() + 5 * 60 * 60 * 1000)
    expect(to(OWNER)).toHaveLength(1)
  })

  it('keeps an email it couldn’t send, unless it may have gone', async () => {
    const { id, bob } = await interviewing()
    failWith = new EmailRefused('no')
    await bob.client.pause({ id, question: 2, draft: '' })
    failWith = null
    await run(0)
    expect(sent).toHaveLength(1)

    await db.update(schema.alert).set({ sentAt: null })
    failWith = new Error('timed out')
    await run(0)
    failWith = null
    await run(0)
    expect(sent).toHaveLength(1)
  })

  it('reminds a client who hasn’t opened the invitation once, then tells the owner once', async () => {
    const { id } = await invited()
    await run(2)
    expect(sent).toEqual([])
    await run(3)
    await run(4)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ to: BOB, subject: 'A reminder: Bill invited you to chat about Bakery' })
    const token = sent[0]!.text.match(/\/invite#(\S+)/)![1]!
    // The new link works, and the first one still does.
    const links = await db.select().from(schema.invitation).where(eq(schema.invitation.projectId, id))
    expect(links).toHaveLength(2)
    expect(links.map((l) => l.tokenHash)).toContain(hashToken(token))

    await run(7)
    await run(8)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toMatchObject({ to: OWNER, subject: 'Bob hasn’t opened your invitation' })
    expect(sent[1]!.text).toContain('I sent one reminder on')
  })

  it('does nothing on a preview, which holds a copy of the real addresses', async () => {
    await invited()
    const preview = { ...deps(), env: { ...env, VERCEL_ENV: 'preview' as const } }
    await dailyRun(preview, Date.now() + 3 * DAY + 60_000)
    expect(sent).toEqual([])
  })

  it('leaves the reminding to the owner when it is turned off', async () => {
    const { id, owner } = await invited()
    await owner.owner.setReminders({ id, remind: false })
    await run(3)
    expect(sent).toEqual([])
    await run(7)
    expect(to(BOB)).toEqual([])
    expect(to(OWNER)[0]!.text).toContain('No reminder went to them.')
  })

  it('tries a refused reminder again, and leaves no spare link behind', async () => {
    const { id } = await invited()
    failWith = new EmailRefused('no')
    await run(3)
    expect(await db.select().from(schema.invitation).where(eq(schema.invitation.projectId, id))).toHaveLength(1)
    failWith = null
    await run(4)
    expect(to(BOB)).toHaveLength(1)
    expect((await (await callerFor(OWNER)).owner.project({ id })).reminder).toMatchObject({
      kind: 'remind_unopened',
      sentAt: expect.any(Date),
    })
  })

  it('reminds a client who stopped partway', async () => {
    const { id, bob } = await interviewing()
    await bob.client.pause({ id, question: 2, draft: '' })
    sent.length = 0
    await run(3)
    expect(sent).toMatchObject([{ to: BOB, subject: 'Pick up where you left off: Bakery' }])
    await run(7)
    expect(sent[1]).toMatchObject({ to: OWNER, subject: 'Bob stopped partway through' })
    expect(sent[1]!.text).toContain('topics done')
  })

  it('reminds about an unchecked document, and asks for the sign-off once it is checked', async () => {
    const { id, bob } = await interviewing()
    await bob.client.finish({ id })
    expect(sent).toHaveLength(1)
    sent.length = 0
    await run(3)
    expect(sent).toMatchObject([{ to: BOB, subject: 'Your document is ready to check: Bakery' }])
    sent.length = 0

    script.say(written())
    await bob.client.writeDocument({ id })
    const view = await bob.client.document({ id })
    if (view.stage !== 'written') throw new Error(view.stage)
    const [first, ...others] = view.parts.map(({ key, revision }) => ({ id, version: 1, key, revision }))
    await bob.client.checkPart(first!)
    await bob.client.saveCorrection({ id, version: 1, key: first!.key, seen: '', draft: 'Not quite' })
    for (const which of others) await bob.client.checkPart(which)
    // Not while a correction is waiting, even to a part they had confirmed.
    expect(sent).toHaveLength(0)
    await bob.client.saveCorrection({ id, version: 1, key: first!.key, seen: 'Not quite', draft: '' })
    expect(sent).toMatchObject([{ to: OWNER, subject: 'Bakery is ready for your sign-off' }])
    await run(10)
    expect(sent).toHaveLength(1)

    // The sign-off leaves an event for the agent and no email, and a lost one is found again.
    const ready = () => db.select().from(schema.alert).where(eq(schema.alert.kind, 'ready_to_build'))
    await (await callerFor(OWNER)).owner.signOff({ id, version: 1 })
    expect(await ready()).toHaveLength(1)
    await db.delete(schema.alert).where(eq(schema.alert.kind, 'ready_to_build'))
    await run(0)
    await run(1)
    expect(await ready()).toMatchObject([{ key: '1' }])
    expect(sent).toHaveLength(1)
  })
})
