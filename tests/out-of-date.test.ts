import { asc, eq } from 'drizzle-orm'
import { beforeEach, expect, it } from 'vitest'
import { schema } from '../server/db/client.js'
import { PART_KEYS } from '../server/parts.js'
import { appRouter } from '../server/router.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { OWNER, withDatabase } from './database.js'
import { openPage } from './page.js'
import { ask, call, reply, scripted } from './scripted.js'

const BOB = 'bob@example.com'

withDatabase('a page that is out of date', ({ db, env }) => {
  const email = { send: async () => {} }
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
  const exchanges = () => db.select().from(schema.exchange).orderBy(asc(schema.exchange.number))

  /** At the first question, with a page showing it. */
  const started = async () => {
    const owner = await callerFor(OWNER)
    const { id } = await owner.owner.createProject({ clientEmail: BOB, name: 'Bakery orders', clientName: 'Bob' })
    await owner.owner.invite({ id, fromName: 'Bill' })
    const bob = await callerFor(BOB)
    script.say(reply([ask('How do orders arrive?')]))
    await bob.client.start({ id })
    return { id, owner, bob, page: await openPage(bob.client, id) }
  }
  /** Finished on another page, then opened again by the owner, and at the first question of the new round. */
  const nextRound = async ({ id, owner, bob }: Awaited<ReturnType<typeof started>>) => {
    await (await openPage(bob.client, id)).finish()
    const parts = Object.fromEntries(PART_KEYS.map((key) => [key, [{ label: '', text: `About ${key}` }]]))
    script.say(reply([call('write_document', { ...parts, requirements: [{ label: '', text: 'x', refs: [] }] })]))
    await owner.owner.writeDocument({ id })
    await owner.owner.reopen({ id })
  }

  beforeEach(() => {
    script = scripted()
  })

  it('can’t end the next round with an old “I’m done”', async () => {
    const setup = await started()
    const { id, bob, page } = setup
    await nextRound(setup)
    script.say(reply([ask('What is new?')]))
    await bob.client.start({ id })
    await page.finish().catch(() => {})
    expect(await bob.client.interview({ id })).toMatchObject({ stage: 'question', round: 2, question: 'What is new?' })
  })

  it('can’t answer a question from before the owner reopened the interview, once told it isn’t saved', async () => {
    const setup = await started()
    const { page } = setup
    await nextRound(setup)
    expect(await page.keep(1, 'Old words').catch(() => false)).toBe(false)
    script.say(reply([ask('What is new?')]))
    await page.answer(1, 'Old words').catch(() => {})
    expect((await exchanges())[0]).toMatchObject({ answer: null, draft: '' })
  })

  it('can’t replace an answer that another page was told is saved', async () => {
    const { id, bob, page } = await started()
    const other = await openPage(bob.client, id)
    expect(await page.keep(1, 'By phone')).toBeTruthy()
    await other.keep(1, 'By email').catch(() => {})
    expect((await exchanges())[0]).toMatchObject({ draft: 'By phone' })
  })
})
