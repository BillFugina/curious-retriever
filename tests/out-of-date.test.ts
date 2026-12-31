import { randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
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

  const files = () => db.select().from(schema.attachment)
  /** Everything a step could change. The lock's own columns come and go with any try. */
  const stored = async () => [
    (await db.select().from(schema.interview)).map((row) => ({ ...row, busyUntil: null, updatedAt: null })),
    await exchanges(),
    await files(),
    await db.select().from(schema.interviewSession),
    await db.select().from(schema.interviewItem),
  ]
  const slip = { name: 'slip.csv', type: 'text/csv' as const, data: Buffer.from('flour,water').toString('base64') }
  type Page = Awaited<ReturnType<typeof openPage>>

  describe('changes nothing, and is told so,', () => {
    it.each<[string, (other: Page) => Promise<unknown>]>([
      ['other words were kept', (other) => other.keep(1, 'By email')],
      ['an option was picked', (other) => other.keep(1, '', 'By phone')],
      ['a file was added', (other) => other.attach(1, slip)],
      ['the question was answered', (other) => other.send(1, 'By email')],
      ['the question was set aside', (other) => other.setAside(1)],
      ['the interview was finished', (other) => other.finish()],
    ])('once %s on another page', async (_, change) => {
      const { id, bob, page } = await started()
      script.say(reply([ask('Who answers the phone?')]))
      await change(await openPage(bob.client, id))
      const before = await stored()
      const calls = script.requests.length
      for (const press of [
        () => page.keep(1, 'By phone'),
        () => page.answer(1),
        () => page.answer(1, true),
        () => page.attach(1, slip),
        () => page.pause(),
        () => page.finish(),
      ]) {
        await expect(press()).rejects.toThrow('out of date')
      }
      expect(await stored()).toEqual(before)
      expect(script.requests).toHaveLength(calls)
    })

    it.each<[string, (other: Page) => Promise<unknown>]>([
      ['typed', (other) => other.keep(1, 'About forty')],
      ['attached', (other) => other.attach(1, slip)],
      ['taken off', async (other) => other.removeFile((await files())[0]!.id)],
    ])('once something was %s for a question set aside, which it could delete unseen', async (_, change) => {
      const { id, bob, page } = await started()
      await page.attach(1, slip)
      script.say(reply([ask('Who answers the phone?')]))
      await page.setAside(1)
      const [file] = await files()
      await change(await openPage(bob.client, id))
      const before = await stored()
      for (const press of [() => page.leaveOpen(1), () => page.finish(), () => page.removeFile(file!.id)]) {
        await expect(press()).rejects.toThrow('out of date')
      }
      expect(await stored()).toEqual(before)
      // It has seen it now.
      await page.look()
      expect(await page.finish()).toMatchObject({ stage: 'finished' })
    })

    it('once its question made way for another', async () => {
      const { id, bob, page } = await started()
      await (await openPage(bob.client, id)).pause()
      script.say(reply([ask('Where do orders go?')]))
      await bob.client.start({ id })
      await expect(page.send(1, 'Left behind')).rejects.toThrow('out of date')
      expect(await exchanges()).toMatchObject([{ answer: null, draft: '' }, { number: 2 }])
    })

    it.each<[string, () => Promise<unknown>]>([
      ['an ending', () => db.update(schema.interview).set({ ending: 'stopped' })],
      ['setting it aside', () => db.update(schema.exchange).set({ setAsideAt: new Date() })],
      [
        'a new session, before its question,',
        async () => {
          const [session] = await db.select().from(schema.interviewSession)
          await db.insert(schema.interviewSession).values({ ...session!, id: randomUUID(), number: 2 })
        },
      ],
    ])('once %s was cut short, so nothing is called saved that no visit would show', async (_, cutShort) => {
      const { page } = await started()
      await cutShort()
      await expect(page.keep(1, 'Too late')).rejects.toThrow('out of date')
      expect((await exchanges())[0]).toMatchObject({ draft: '' })
    })

    it('when it presses again what already went through', async () => {
      const { id, bob, page } = await started()
      const same = await openPage(bob.client, id)
      script.say(reply([ask('Who answers the phone?')]))
      await page.send(1, 'By phone')
      await expect(same.send(1, 'By phone')).rejects.toThrow('out of date')
      expect(script.requests).toHaveLength(2)
      expect(await same.look()).toMatchObject({ number: 2 })
    })
  })

  it('goes through on the second press, once it has looked again', async () => {
    const { id, bob, page } = await started()
    await (await openPage(bob.client, id)).keep(1, 'By email')
    await expect(page.send(1, 'By phone')).rejects.toThrow('out of date')
    expect(await page.look()).toMatchObject({ number: 1, draft: 'By email' })
    script.say(reply([ask('Who answers the phone?')]))
    expect(await page.send(1, 'By phone')).toMatchObject({ number: 2 })
    expect((await exchanges())[0]).toMatchObject({ answer: 'By phone' })
  })

  it('can’t end the next round with an old “I’m done”', async () => {
    const setup = await started()
    const { id, bob, page } = setup
    await nextRound(setup)
    script.say(reply([ask('What is new?')]))
    await bob.client.start({ id })
    await expect(page.finish()).rejects.toThrow('out of date')
    expect(await bob.client.interview({ id })).toMatchObject({ stage: 'question', round: 2, question: 'What is new?' })
  })

  it('can’t end the next round from a page with no question on it either', async () => {
    const setup = await started()
    // Coming back was cut short before there was a new question, so there is none in either round.
    const [session] = await db.select().from(schema.interviewSession)
    await db.insert(schema.interviewSession).values({ ...session!, id: randomUUID(), number: 2 })
    const page = await setup.bob.client.interview({ id: setup.id })
    expect(page).toMatchObject({ stage: 'paused' })
    await nextRound(setup)
    const revision = 'revision' in page ? page.revision : ''
    await expect(setup.bob.client.finish({ id: setup.id, revision })).rejects.toThrow('out of date')
  })

  it('can’t answer a question from before the owner reopened the interview, once told it isn’t saved', async () => {
    const setup = await started()
    const { page } = setup
    await nextRound(setup)
    await expect(page.keep(1, 'Old words')).rejects.toThrow('out of date')
    script.say(reply([ask('What is new?')]))
    await expect(page.send(1, 'Old words')).rejects.toThrow('out of date')
    expect((await exchanges())[0]).toMatchObject({ answer: null, draft: '' })
  })

  it('can’t replace an answer that another page was told is saved', async () => {
    const { id, bob, page } = await started()
    const other = await openPage(bob.client, id)
    await page.keep(1, 'By phone')
    await expect(other.keep(1, 'By email')).rejects.toThrow('out of date')
    expect((await exchanges())[0]).toMatchObject({ draft: 'By phone' })
  })

  it('can’t send words that another page put in place of the ones it kept', async () => {
    const { id, bob, page } = await started()
    await page.keep(1, 'By phone')
    await (await openPage(bob.client, id)).keep(1, 'By email')
    await expect(page.answer(1)).rejects.toThrow('out of date')
    expect((await exchanges())[0]).toMatchObject({ answer: null, draft: 'By email' })
  })

  it('can’t come between another page’s press and what it does', async () => {
    const { id, bob, page } = await started()
    const other = await openPage(bob.client, id)
    const both = await Promise.allSettled([page.keep(1, 'By phone'), other.keep(1, 'By email')])
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    const kept = both[0].status === 'fulfilled' ? 'By phone' : 'By email'
    expect((await exchanges())[0]).toMatchObject({ draft: kept })
  })

  it('waits while another page’s next question is thought of, whatever it presses', async () => {
    const { id, bob, page } = await started()
    const { respond } = script.model
    const said: string[] = []
    script.say(reply([ask('Who answers the phone?')]))
    script.model.respond = async (request) => {
      for (const press of [() => page.keep(1, 'Other words'), () => page.pause(), () => page.finish()]) {
        await press().catch((error: Error) => said.push(error.message))
      }
      return respond(request)
    }
    // Made after that, so its model is the one above.
    const during = await openPage((await callerFor(BOB)).client, id)
    expect(await during.setAside(1, 'About forty', 'By phone')).toMatchObject({ number: 2 })
    expect(said).toEqual(Array(3).fill('Still working on your last step. Give it a moment.'))
    expect((await exchanges())[0]).toMatchObject({ draft: 'About forty', choice: 'By phone', answer: null })
    expect(await bob.client.interview({ id })).toMatchObject({ stage: 'question', number: 2 })
  })

  describe('is only one that shows something else, so an answer still goes through', () => {
    it.each<[string, (setup: Awaited<ReturnType<typeof started>>) => Promise<unknown>]>([
      ['hours later', () => db.update(schema.interviewSession).set({ lastActivityAt: new Date(0) })],
      ['after “Save and exit” on another page', async ({ id, bob }) => (await openPage(bob.client, id)).pause()],
      ['after “Continue” there', async ({ id, bob }) => bob.client.start({ id })],
      [
        'after the owner added to the project',
        async ({ id, owner }) => {
          await owner.owner.addNote({ id, title: '', body: 'Sells sourdough', private: false })
          await owner.owner.addTopic({ id, text: 'Gift cards' })
          await owner.owner.addQuestion({ id, text: 'Do cafes pay monthly?' })
        },
      ],
    ])('%s', async (_, change) => {
      const setup = await started()
      await change(setup)
      script.say(reply([ask('Who answers the phone?')]))
      expect(await setup.page.send(1, 'By phone')).toMatchObject({ number: 2 })
    })

    it('after the next question couldn’t be fetched, without looking again', async () => {
      const { page } = await started()
      script.say(new Error('overloaded'))
      await expect(page.send(1, 'By phone')).rejects.toThrow('try again')
      script.say(reply([ask('Who answers the phone?')]))
      expect(await page.send(1, 'By phone')).toMatchObject({ number: 2 })
    })
  })

  it('is told to reload when it is from before pages said what they show', async () => {
    const { id, bob } = await started()
    const before = await stored()
    const old = bob.client as unknown as Record<string, (input: unknown) => Promise<unknown>>
    const answer = { question: 1, text: 'By phone', choice: '', skipped: false, files: [] }
    for (const press of [
      () => old.answer!({ id, answer }),
      () => old.keep!({ id, question: 1, draft: 'By phone', choice: '' }),
      () => old.pause!({ id, question: 1 }),
      () => old.leaveOpen!({ id, question: 1, sure: true }),
      () => old.finish!({ id, setAside: [] }),
      () => old.attach!({ id, question: 1, file: slip }),
      () => old.removeFile!({ id, question: 1, fileId: randomUUID() }),
    ]) {
      await expect(press()).rejects.toThrow('from before an update. Copy anything you’ve typed')
    }
    expect(await stored()).toEqual(before)
  })

  it('is no way in for anyone else, who might know what it shows', async () => {
    const { id, owner, bob } = await started()
    const before = await stored()
    // The owner isn't the client either.
    const { keep, answer, leaveOpen, pause, finish, attach, removeFile } = owner.client
    const steps = { keep, answer, leaveOpen, pause, finish, attach, removeFile }
    const theirs = await openPage({ ...steps, interview: bob.client.interview }, id)
    for (const press of [
      () => theirs.keep(1, 'Mine now'),
      () => theirs.answer(1),
      () => theirs.leaveOpen(1),
      () => theirs.pause(),
      () => theirs.finish(),
      () => theirs.attach(1, slip),
      () => theirs.removeFile(randomUUID()),
    ]) {
      await expect(press()).rejects.toThrow('isn’t here')
    }
    expect(await stored()).toEqual(before)
  })
})
