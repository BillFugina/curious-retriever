import { asc, eq } from 'drizzle-orm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { schema } from '../server/db/client.js'
import { appRouter } from '../server/router.js'
import { TRIAL_QUESTIONS } from '../server/trial-limits.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { OWNER, withDatabase } from './database.js'
import { openPage } from './page.js'
import { ask, call, reply, scripted } from './scripted.js'

const BOB = 'bob@example.com'

withDatabase('one step of the interview', ({ db, env, watch }) => {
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

  /** Invited, and not started. */
  const invited = async () => {
    const owner = await callerFor(OWNER)
    const { id } = await owner.owner.createProject({ clientEmail: BOB, name: '', clientName: '' })
    await owner.owner.invite({ id, fromName: 'Bill' })
    return { id, owner, bob: await callerFor(BOB) }
  }
  /** At the first question, with a page showing it. */
  const started = async () => {
    const { id, owner, bob } = await invited()
    script.say(reply([ask('How do orders arrive?')]))
    await bob.client.start({ id })
    return { id, owner, bob, page: await openPage(bob.client, id) }
  }
  type Setup = Awaited<ReturnType<typeof started>>
  /** The first question set aside, and at the second. */
  const oneAside = async () => {
    const setup = await started()
    await setup.page.attach(1, slip)
    script.say(reply([ask('Who answers the phone?')]))
    await setup.page.setAside(1, 'About forty')
    return setup
  }
  /** Only the question set aside is left, since the client asked to stop. */
  const atTheEnd = async () => {
    const setup = await oneAside()
    script.say(reply([...(await marks(setup.id)), done(true)]))
    await setup.page.send(2, 'I do')
    return setup
  }
  const slip = { name: 'slip.csv', type: 'text/csv' as const, data: Buffer.from('flour,water').toString('base64') }
  const learned = () => [
    call('set_names', { client_name: 'Bob', project_name: 'Bakery orders' }),
    call('propose_requirement', { topic_ref: 't1', requirement: 'Forty orders a day', priority: 'must' }),
  ]
  /** In the same order each time, because what a cut-off run stored is compared with a whole one. */
  const marks = async (id: string) => {
    const { interviewTopic } = schema
    const topics = await db
      .select()
      .from(interviewTopic)
      .where(eq(interviewTopic.projectId, id))
      .orderBy(asc(interviewTopic.position))
    return topics.map((t) => call('mark_topic', { topic_ref: t.ref, status: 'open' }))
  }
  const done = (stopped: boolean) => call('finish_interview', { closing: 'All done.', client_asked_to_stop: stopped })
  const nothingMore = () => reply([call('queue_follow_ups', { follow_ups: [] })])

  beforeEach(() => {
    script = scripted()
    // Alerts and trial summaries say so when they are cut off.
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => void vi.restoreAllMocks())

  /** Everything the interview has stored, apart from money, the lock, and what is never the same twice. */
  const stored = async (id: string) => {
    // Taking the lock makes the row, so having none is the same as having a new one.
    const [row] = await db.select().from(schema.interview).where(eq(schema.interview.projectId, id))
    const { status = 'open', closing = '', ending = '', reviewPasses = 0, reviewedAnswers = 0 } = row ?? {}
    const all = [
      { status, closing, ending, reviewPasses, reviewedAnswers },
      await db
        .select()
        .from(schema.interviewSession)
        .where(eq(schema.interviewSession.projectId, id))
        .orderBy(asc(schema.interviewSession.number)),
      await db
        .select({ seq: schema.interviewMessage.seq, payload: schema.interviewMessage.payload })
        .from(schema.interviewMessage)
        .innerJoin(schema.interviewSession, eq(schema.interviewSession.id, schema.interviewMessage.sessionId))
        .where(eq(schema.interviewSession.projectId, id))
        .orderBy(asc(schema.interviewSession.number), asc(schema.interviewMessage.seq)),
      await db
        .select()
        .from(schema.interviewTopic)
        .where(eq(schema.interviewTopic.projectId, id))
        .orderBy(asc(schema.interviewTopic.position)),
      await db
        .select()
        .from(schema.interviewItem)
        .where(eq(schema.interviewItem.projectId, id))
        .orderBy(asc(schema.interviewItem.position)),
      await db
        .select()
        .from(schema.exchange)
        .where(eq(schema.exchange.projectId, id))
        .orderBy(asc(schema.exchange.number)),
      // Sealed differently every time.
      await db
        .select({ name: schema.attachment.name, on: schema.attachment.exchangeNumber })
        .from(schema.attachment)
        .where(eq(schema.attachment.projectId, id)),
      await db.select().from(schema.ownerQuestion).where(eq(schema.ownerQuestion.projectId, id)),
      await db
        .select({ name: schema.project.name, clientName: schema.project.clientName })
        .from(schema.project)
        .where(eq(schema.project.id, id)),
    ]
    return JSON.parse(
      JSON.stringify(all)
        .replace(/"\d{4}-\d\d-\d\dT[\d:.]+Z"/g, '"a time"')
        .replace(/[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}/g, 'an id')
        .replace(/toolu_\d+/g, 'a call')
        .replace(/"version":"[\da-f]{16}"/g, '"version":"a version"'),
    ) as unknown[]
  }

  interface Step {
    id: string
    /** What the model says to it. */
    says: () => Promise<void>
    press: () => Promise<unknown>
    /** "Continue", for a step in two parts that was cut off between them. */
    goOn?: () => Promise<unknown>
  }

  /**
   * Cuts a step off before each of its writes in turn, each time in a project of its own. However far it got, what is
   * stored has to come out the same.
   */
  const cutOffAnywhere = async (ready: () => Promise<Step>) => {
    const again = () => {
      script = scripted()
      return ready()
    }
    /** Presses, cut off just before the write with this number. The lock then runs out. */
    const cutAt = async (write: number, { id, press }: Step) => {
      let writes = 0
      watch((statement) => {
        if (writes >= write || (!statement.startsWith('select') && ++writes === write)) throw new Error('cut off')
      })
      const cut = await press().then(
        () => false,
        () => true,
      )
      watch(() => {})
      await db.update(schema.interview).set({ busyUntil: null }).where(eq(schema.interview.projectId, id))
      return cut
    }

    const whole = await again()
    const before = await stored(whole.id)
    await whole.says()
    await whole.press()
    const after = await stored(whole.id)
    expect(after).not.toEqual(before)

    const left = { before: 0, between: 0, after: 0 }
    for (let write = 1; ; write++) {
      const step = await again()
      const { id, says, press, goOn } = step
      await says()
      if (!(await cutAt(write, step))) break
      const now = JSON.stringify(await stored(id))
      if (now === JSON.stringify(before)) {
        left.before++
        // The same press again does all of it.
        script.queue.length = 0
        await says()
        await press()
      } else if (goOn && now !== JSON.stringify(after)) {
        left.between++
        await goOn()
      } else {
        left.after++
      }
      expect(await stored(id), `cut off at write ${write}`).toEqual(after)
    }
    return left
  }

  it.each<[string, () => Promise<Step>]>([
    [
      'opening the interview',
      async () => {
        const { id, owner, bob } = await invited()
        await owner.owner.addQuestion({ id, text: 'Do cafes pay monthly?' })
        return {
          id,
          says: async () => void script.say(reply([ask('How do orders arrive?')])),
          press: () => bob.client.start({ id }),
        }
      },
    ],
    [
      'an answer',
      async () => {
        const { id, page } = await started()
        await page.keep(1, 'By phone')
        return {
          id,
          says: async () => void script.say(reply([...learned(), ask('Who answers the phone?')])),
          press: () => page.answer(1),
        }
      },
    ],
    [
      'an answer that opens a new session, with a topic and a question the owner has added',
      async () => {
        const { id, owner, page } = await started()
        await page.keep(1, 'By phone')
        await owner.owner.addTopic({ id, text: 'Deliveries' })
        await owner.owner.addQuestion({ id, text: 'Do cafes pay monthly?' })
        return {
          id,
          says: async () => void script.say(reply([...learned(), ask('Who answers the phone?')])),
          press: () => page.answer(1),
        }
      },
    ],
    [
      'setting a question aside',
      async () => {
        const { id, page } = await started()
        await page.keep(1, 'About forty')
        return {
          id,
          says: async () => void script.say(reply([ask('Who answers the phone?')])),
          press: () => page.answer(1, true),
        }
      },
    ],
    [
      'an answer that takes a late one along',
      async () => {
        const { id, page } = await oneAside()
        await page.send(1, 'By phone')
        await page.keep(2, 'I do')
        return { id, says: async () => void script.say(reply([ask('When?')])), press: () => page.answer(2) }
      },
    ],
    [
      'the last answer',
      async () => {
        const { id, page } = await started()
        await page.keep(1, 'By phone')
        return {
          id,
          says: async () => void script.say(reply([...(await marks(id)), done(false)]), nothingMore()),
          press: () => page.answer(1),
        }
      },
    ],
    [
      'the last answer, with a question still set aside',
      async () => {
        const { id, page } = await oneAside()
        await page.keep(2, 'I do')
        return {
          id,
          says: async () => void script.say(reply([...(await marks(id)), done(false)])),
          press: () => page.answer(2),
        }
      },
    ],
    [
      'asking to stop, with a question of the owner’s waiting',
      async () => {
        const { id, owner, page } = await started()
        await page.keep(1, 'That’s all I know')
        await owner.owner.addQuestion({ id, text: 'Do cafes pay monthly?' })
        return {
          id,
          says: async () => void script.say(reply([...(await marks(id)), done(true)])),
          press: () => page.answer(1),
        }
      },
    ],
    [
      '“I’m done”, with a question of each kind waiting',
      async () => {
        const { id, owner, page } = await oneAside()
        script.say(reply([ask('When?')]))
        await page.setAside(2, 'Hm')
        await page.send(1, 'By phone')
        await owner.owner.addQuestion({ id, text: 'Do cafes pay monthly?' })
        return { id, says: async () => {}, press: () => page.finish() }
      },
    ],
    [
      '“I still don’t know”',
      async () => {
        const { id, page } = await oneAside()
        return { id, says: async () => {}, press: () => page.leaveOpen(1) }
      },
    ],
  ])('stores all of %s or none of it, wherever the server is cut off', async (_, ready) => {
    const left = await cutOffAnywhere(ready)
    // Noting that the client was here, and taking the lock, come before anything else.
    expect(left.before).toBeGreaterThan(2)
    expect(left.after).toBeGreaterThan(0)
  })

  it.each<[string, () => Promise<Step>]>([
    [
      'answering the last question set aside',
      async () => {
        const { id, bob, page } = await atTheEnd()
        await page.keep(1, 'By phone')
        return { id, says: async () => {}, press: () => page.answer(1), goOn: () => bob.client.start({ id }) }
      },
    ],
    [
      'leaving the last question set aside open',
      async () => {
        const { id, bob, page } = await atTheEnd()
        return { id, says: async () => {}, press: () => page.leaveOpen(1), goOn: () => bob.client.start({ id }) }
      },
    ],
    [
      'the last answer in a trial',
      async () => {
        const { id, bob, page } = await started()
        await db.insert(schema.trial).values({ emailHash: id, projectId: id })
        await db.update(schema.exchange).set({ number: TRIAL_QUESTIONS }).where(eq(schema.exchange.projectId, id))
        await page.look()
        await page.keep(TRIAL_QUESTIONS, 'By phone')
        return {
          id,
          says: async () => {},
          press: () => page.answer(TRIAL_QUESTIONS),
          goOn: () => bob.client.start({ id }),
        }
      },
    ],
  ])('still ends as it should when %s is cut off between its two parts', async (_, ready) => {
    const left = await cutOffAnywhere(ready)
    expect(left.between).toBeGreaterThan(0)
    const all = await db.select().from(schema.interview)
    expect(new Set(all.map((row) => row.status))).toEqual(new Set(['finished']))
  })

  it('takes no more statements than it needs to, each of them a request of its own in production', async () => {
    const { page }: Setup = await started()
    let sent = 0
    watch(() => sent++)
    const counted = async (step: () => Promise<unknown>) => {
      sent = 0
      await step()
      return sent
    }
    script.say(reply([...learned(), ask('Who answers the phone?')]))
    const kept = await counted(() => page.keep(1, 'By phone'))
    const answered = await counted(() => page.answer(1))
    expect(answered).toBeLessThanOrEqual(35)
    expect(kept + answered).toBeLessThanOrEqual(55)
  })
})
