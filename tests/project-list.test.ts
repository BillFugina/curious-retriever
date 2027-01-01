import { eq } from 'drizzle-orm'
import { beforeEach, expect, it } from 'vitest'
import { schema } from '../server/db/client.js'
import { PART_KEYS } from '../server/parts.js'
import { appRouter } from '../server/router.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { OWNER, withDatabase } from './database.js'
import { upToDate } from './page.js'
import { ask, call, reply, scripted } from './scripted.js'

const BOB = 'bob@example.com'
const ANN = 'ann@example.com'

withDatabase('the list of projects', ({ db, env, watch }) => {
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
    return upToDate(createCallerFactory(appRouter)({ user, deps: { db, env, email, model: script.model } }))
  }
  type Caller = Awaited<ReturnType<typeof callerFor>>

  /** What the list says of a project, once it is sure that the project's own page says the same. */
  const listed = async (owner: Caller, id: string) => {
    const found = (await owner.owner.projects()).find((p) => p.id === id)!
    const interview = await owner.owner.interview({ id })
    const { current } = await owner.owner.document({ id })
    expect({
      stage: found.interview,
      done: found.topics.covered + found.topics.open,
      total: found.topics.total,
      lastAnsweredAt: found.lastAnsweredAt,
      toSortOut: found.toSortOut,
      document: found.document,
    }).toEqual({
      stage: interview.stage,
      done: interview.done,
      total: interview.total,
      lastAnsweredAt: interview.lastAnsweredAt,
      toSortOut: interview.toSortOut.length,
      document: current && { checked: current.checked, total: current.total, signedOffAt: current.signedOffAt },
    })
    return found
  }

  beforeEach(() => {
    script = scripted()
  })

  it('says where a project stands at every step, as its own page does', async () => {
    const owner = await callerFor(OWNER)
    const { id } = await owner.owner.createProject({ clientEmail: BOB, name: 'Bakery', clientName: 'Bob' })
    await owner.owner.addTopic({ id, text: 'Pickup times' })
    // Another client's, which none of this may show up in.
    const other = await owner.owner.createProject({ clientEmail: ANN, name: 'Theatre seats' })
    expect(await listed(owner, id)).toMatchObject({
      interview: 'none',
      lastAnsweredAt: null,
      topics: { covered: 0, open: 0, total: 13 },
      toSortOut: 0,
      document: null,
      appToCheck: false,
    })

    await owner.owner.invite({ id, fromName: 'Bill' })
    const bob = await callerFor(BOB)
    script.say(reply([ask('How do orders arrive?')]))
    await bob.client.start({ id })
    expect(await listed(owner, id)).toMatchObject({ interview: 'open', lastAnsweredAt: null })

    script.say(
      reply([
        call('flag_conflict', { topic_ref: 't1', description: '40 loaves or 60?' }),
        call('add_open_question', { topic_ref: 't2', question: 'Who covers holidays?' }),
        call('mark_topic', { topic_ref: 't1', status: 'covered' }),
        call('mark_topic', { topic_ref: 't2', status: 'open' }),
        call('skip_topic', { topic_ref: 't3', reason: 'They know what they want' }),
        ask('Who answers?'),
      ]),
    )
    await bob.client.answer({ id, answer: { question: 1, text: 'By phone', choice: '', skipped: false } })
    const going = await listed(owner, id)
    expect(going).toMatchObject({ topics: { covered: 1, open: 1, total: 12 }, toSortOut: 2 })
    expect(going.lastAnsweredAt).toBeInstanceOf(Date)
    expect(going.clientSeenAt).toBeInstanceOf(Date)

    const [item] = (await owner.owner.interview({ id })).toSortOut
    await owner.owner.answerOpen({ id, ref: item!.ref, text: 'Always 60' })
    // The topic that was skipped is back, and the other is new.
    await owner.owner.addTopic({ id, text: 'Goals, and what is out of scope' })
    await owner.owner.addTopic({ id, text: 'Holidays' })
    expect(await listed(owner, id)).toMatchObject({ topics: { total: 14 }, toSortOut: 1 })

    await bob.client.finish({ id })
    expect(await listed(owner, id)).toMatchObject({ interview: 'finished', document: null })

    script.say(
      reply([
        call('write_document', {
          ...Object.fromEntries(PART_KEYS.map((key) => [key, [{ label: '', text: `About ${key}` }]])),
          requirements: [],
        }),
      ]),
    )
    const view = await bob.client.writeDocument({ id })
    if (view.stage !== 'written') throw new Error(view.stage)
    expect(await listed(owner, id)).toMatchObject({ document: { checked: 0, total: 10, signedOffAt: null } })
    for (const { key, revision } of view.parts) await bob.client.checkPart({ id, version: 1, key, revision })
    expect(await listed(owner, id)).toMatchObject({ document: { checked: 10 } })

    // A part with a correction waiting isn't settled, and its words are the client's alone.
    const which = { id, version: 1, key: view.parts[0]!.key }
    await bob.client.saveCorrection({ ...which, seen: '', draft: 'Dani is missing' })
    const unfinished = await listed(owner, id)
    expect(unfinished).toMatchObject({ document: { checked: 9 } })
    expect(JSON.stringify(unfinished)).not.toContain('Dani')
    await bob.client.saveCorrection({ ...which, seen: 'Dani is missing', draft: '' })

    await owner.owner.signOff({ id, version: 1 })
    expect((await listed(owner, id)).document!.signedOffAt).toBeInstanceOf(Date)

    // The next round has no document of its own yet.
    await owner.owner.reopen({ id })
    expect(await listed(owner, id)).toMatchObject({ interview: 'open', document: null })

    expect(await listed(owner, other.id)).toMatchObject({
      interview: 'none',
      topics: { covered: 0, open: 0, total: 12 },
      toSortOut: 0,
      document: null,
    })
  })

  it('asks the database no more for many projects than for one', async () => {
    const owner = await callerFor(OWNER)
    const add = (n: number) => owner.owner.createProject({ clientEmail: `client-${n}@example.com` })
    let asked = 0
    watch(() => (asked += 1))
    const reading = async () => {
      asked = 0
      const list = await owner.owner.projects()
      return { asked, projects: list.length }
    }
    await add(0)
    const one = await reading()
    for (let n = 1; n < 5; n++) await add(n)
    expect(one.asked).toBeGreaterThan(0)
    expect(await reading()).toEqual({ asked: one.asked, projects: 5 })
  })
})
