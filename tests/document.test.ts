import { eq, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { beforeEach, expect, it } from 'vitest'
import { schema } from '../server/db/client.js'
import type { Email } from '../server/email/email.js'
import { PART_KEYS, type Line, type PartKey } from '../server/parts.js'
import { appRouter } from '../server/router.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { OWNER, withDatabase } from './database.js'
import { upToDate } from './page.js'
import { ask, call, reply, scripted } from './scripted.js'

const BOB = 'bob@example.com'
const ANN = 'ann@example.com'

withDatabase('the requirements document', ({ db, env, pool }) => {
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
    return upToDate(createCallerFactory(appRouter)({ user, deps: { db, env, email, model: script.model } }))
  }

  const written = (changes: Partial<Record<PartKey, unknown[]>> = {}) =>
    reply([
      call('write_document', {
        ...Object.fromEntries(PART_KEYS.map((key) => [key, [{ label: '', text: `About ${key}` }]])),
        requirements: [{ label: 'Must have', text: 'Order online', refs: ['f1'] }],
        ...changes,
      }),
    ])
  const rewrite = (parts: { key: PartKey; lines: Line[] }[]) => reply([call('rewrite_parts', { parts })])

  /** A project Bob has finished being interviewed about, with two requirements recorded. */
  const interviewed = async () => {
    const owner = await callerFor(OWNER)
    const { id } = await owner.owner.createProject({ clientEmail: BOB, name: 'Bakery', clientName: 'Bob' })
    await owner.owner.addNote({ id, title: '', body: 'Bob seems hard up.', private: false })
    await owner.owner.invite({ id, fromName: 'Bill' })
    const bob = await callerFor(BOB)
    script.say(reply([ask('How do orders arrive?')]))
    await bob.client.start({ id })
    script.say(
      reply([
        call('propose_requirement', { topic_ref: 't1', requirement: 'Order online', priority: 'must' }),
        call('propose_requirement', { topic_ref: 't1', requirement: 'A morning list', priority: 'should' }),
        ask('Who answers?'),
      ]),
    )
    await bob.client.answer({ id, answer: { question: 1, text: 'By phone', choice: '', skipped: false } })
    await bob.client.finish({ id })
    return { id, bob, owner }
  }

  const documentFor = async (bob: Awaited<ReturnType<typeof callerFor>>, id: string) => {
    const view = await bob.client.document({ id })
    if (view.stage !== 'written') throw new Error(view.stage)
    return view
  }
  const part = async (bob: Awaited<ReturnType<typeof callerFor>>, id: string, key: PartKey) =>
    (await documentFor(bob, id)).parts.find((p) => p.key === key)!
  const checkAll = async (bob: Awaited<ReturnType<typeof callerFor>>, id: string) => {
    const { version, parts } = await documentFor(bob, id)
    for (const { key, revision } of parts) await bob.client.checkPart({ id, version, key, revision })
  }

  /** Does something just as another tab changes the document: before that is done, but too late to see it. */
  const justAs = async (change: string, act: () => Promise<unknown>) => {
    const other = await pool.connect()
    try {
      await other.query('begin')
      await other.query(change)
      let said: string | undefined
      const acted = act().then(
        () => (said = 'done'),
        (error: Error) => (said = error.message),
      )
      const waiting = `select 1 from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`
      while (!said && !(await pool.query(waiting)).rowCount) await new Promise((resolve) => setTimeout(resolve, 5))
      await other.query('commit')
      return await acted
    } finally {
      other.release(true)
    }
  }

  beforeEach(() => {
    script = scripted()
  })

  it('is written once, without the owner’s notes and with every recorded requirement', async () => {
    const { id, bob } = await interviewed()
    expect(await bob.client.document({ id })).toMatchObject({ stage: 'unwritten' })

    script.say(written())
    await bob.client.writeDocument({ id })
    const view = await documentFor(bob, id)
    expect(view.parts.map((p) => p.key)).toEqual(PART_KEYS)
    expect(view).toMatchObject({ version: 1, signedOff: false })
    expect((await part(bob, id, 'requirements')).lines).toEqual([
      { label: 'Must have', text: 'Order online' },
      { label: 'Should have', text: 'A morning list' },
    ])
    const sent = JSON.stringify(script.requests.at(-1)!.messages)
    expect(sent).toContain('By phone')
    expect(sent).not.toContain('hard up')

    const calls = script.requests.length
    await bob.client.writeDocument({ id })
    expect(script.requests).toHaveLength(calls)
  })

  it('can be tried again after the model fails', async () => {
    const { id, bob } = await interviewed()
    script.say(new Error('overloaded'))
    await expect(bob.client.writeDocument({ id })).rejects.toThrow('Try again')
    expect(await bob.client.document({ id })).toMatchObject({ stage: 'unwritten' })
    script.say(written())
    expect(await bob.client.writeDocument({ id })).toMatchObject({ stage: 'written' })
  })

  it('publishes what the retry wrote when the version couldn’t be stored', async () => {
    const { id, bob } = await interviewed()
    const goals = (text: string) => written({ goals: [{ label: '', text }] })
    script.say(goals('From the first attempt'), goals('From the second attempt'))

    // The database takes the parts, then refuses the version.
    await db.execute(sql`alter table prd add constraint no_version check (version < 1)`)
    const error = await bob.client.writeDocument({ id }).catch((e: Error) => e.message)
    await db.execute(sql`alter table prd drop constraint no_version`)
    expect(error).toContain('insert into "prd"')
    const left = await db.select().from(schema.prdPart)

    await bob.client.writeDocument({ id })
    expect((await part(bob, id, 'goals')).lines).toEqual([{ label: '', text: 'From the second attempt' }])
    // All of it or none of it.
    expect(left).toEqual([])
  })

  it('replaces parts left behind by a write that never stored its version', async () => {
    const { id, bob } = await interviewed()
    const lines = [{ label: '', text: 'Left behind' }]
    await db.insert(schema.prdPart).values({ projectId: id, version: 1, key: 'goals', lines })

    script.say(written())
    await bob.client.writeDocument({ id })
    expect((await part(bob, id, 'goals')).lines).toEqual([{ label: '', text: 'About goals' }])
  })

  it('is checked part by part, corrected, then signed off', async () => {
    const { id, bob, owner } = await interviewed()
    script.say(written())
    await bob.client.writeDocument({ id })
    const users = await part(bob, id, 'users')
    await bob.client.checkPart({ id, version: 1, key: 'users', revision: users.revision })
    expect(await part(bob, id, 'users')).toMatchObject({ checked: true })
    await expect(owner.owner.signOff({ id, version: 1 })).rejects.toThrow('hasn’t checked every part')

    script.say(
      rewrite([
        { key: 'users', lines: [...users.lines, { label: 'Dani', text: 'Takes phone orders' }] },
        { key: 'problem', lines: [{ label: '', text: 'About problem' }] },
      ]),
    )
    await bob.client.fixPart({ id, version: 1, key: 'users', correction: 'Dani is missing' })
    expect(await part(bob, id, 'users')).toMatchObject({
      checked: false,
      revision: 2,
      lines: [
        { label: '', text: 'About users' },
        { label: 'Dani', text: 'Takes phone orders', changed: true },
      ],
    })
    // A part handed back word for word isn't a change.
    expect(await part(bob, id, 'problem')).toMatchObject({ revision: 1 })

    // Confirming the words that were there before does nothing.
    await bob.client.checkPart({ id, version: 1, key: 'users', revision: 1 })
    expect(await part(bob, id, 'users')).toMatchObject({ checked: false })

    script.say(rewrite([]))
    await expect(bob.client.fixPart({ id, version: 1, key: 'users', seen: '', correction: 'Hello' })).rejects.toThrow(
      'didn’t change',
    )

    // It's still theirs to finish or delete.
    expect(await part(bob, id, 'users')).toMatchObject({ draft: 'Hello' })
    await bob.client.saveCorrection({ id, version: 1, key: 'users', seen: 'Hello', draft: '' })
    await checkAll(bob, id)
    expect((await part(bob, id, 'users')).lines.at(-1)).toEqual({ label: 'Dani', text: 'Takes phone orders' })
    expect(await owner.owner.signOff({ id, version: 1 })).toMatchObject({
      current: { checked: 10, total: 10, signedOffAt: expect.any(Date) },
    })
    await expect(bob.client.fixPart({ id, version: 1, key: 'users', correction: 'More' })).rejects.toThrow('signed off')

    const { filename, markdown } = await owner.owner.exportDocument({ id, version: 1 })
    expect(filename).toBe('bakery-v1.md')
    expect(markdown).toContain('# Bakery: requirements')
    expect(markdown).toContain('signed off')
    expect(markdown).toContain('### Must have\n\n- **R1.** Order online')
    expect(markdown).toContain('- **Dani:** Takes phone orders')
  })

  it('keeps a correction the client hasn’t finished, for them alone', async () => {
    const { id, bob, owner } = await interviewed()
    script.say(written())
    await bob.client.writeDocument({ id })
    const which = { id, version: 1, key: 'users' as const }
    expect(await part(bob, id, 'users')).toMatchObject({ draft: '' })

    await bob.client.saveCorrection({ ...which, seen: '', draft: '  Dani is missi ' })
    expect(await part(bob, id, 'users')).toMatchObject({ draft: 'Dani is missi', revision: 1, checked: false })
    expect(await part(bob, id, 'goals')).toMatchObject({ draft: '' })
    expect(JSON.stringify(await owner.owner.document({ id }))).not.toContain('Dani')
    expect((await owner.owner.exportDocument({ id, version: 1 })).markdown).not.toContain('Dani')

    // Another part's correction rewrites this one too. The words stay, and the writer never sees them.
    script.say(rewrite([{ key: 'users', lines: [{ label: '', text: 'Rosa and staff' }] }]))
    await bob.client.fixPart({ id, version: 1, key: 'goals', correction: 'Rosa has staff' })
    expect(JSON.stringify(script.requests.at(-1)!.messages)).not.toContain('Dani')
    const users = await part(bob, id, 'users')
    expect(users).toMatchObject({ draft: 'Dani is missi', revision: 2 })

    // It can't be called right with a correction waiting.
    await expect(bob.client.checkPart({ ...which, revision: 2 })).rejects.toThrow('Finish it or delete it')
    expect(await part(bob, id, 'users')).toMatchObject({ checked: false })
    await bob.client.saveCorrection({ ...which, seen: 'Dani is missi', draft: ' ' })
    await bob.client.checkPart({ ...which, revision: 2 })
    expect(await part(bob, id, 'users')).toMatchObject({ draft: '', checked: true })

    const other = await owner.owner.createProject({ clientEmail: ANN })
    await owner.owner.invite({ id: other.id, fromName: 'Bill' })
    const ann = await callerFor(ANN)
    await expect(ann.client.saveCorrection({ ...which, seen: '', draft: 'x' })).rejects.toThrow('isn’t here')
    await expect(bob.client.saveCorrection({ ...which, version: 2, seen: '', draft: 'x' })).rejects.toThrow('moved on')
    await checkAll(bob, id)

    // Nor signed off, though every part was called right before they started it.
    await bob.client.saveCorrection({ ...which, seen: '', draft: 'One more thing' })
    expect(await owner.owner.document({ id })).toMatchObject({ current: { checked: 9, total: 10 } })
    expect((await owner.owner.exportDocument({ id, version: 1 })).markdown).toContain('confirmed 9 of 10')
    await expect(owner.owner.signOff({ id, version: 1 })).rejects.toThrow('hasn’t checked every part')
    await bob.client.saveCorrection({ ...which, seen: 'One more thing', draft: '' })
    await owner.owner.signOff({ id, version: 1 })
    await expect(bob.client.saveCorrection({ ...which, seen: '', draft: 'x' })).rejects.toThrow('signed off')
  })

  it('keeps a sent correction until it is made', async () => {
    const { id, bob } = await interviewed()
    script.say(written())
    await bob.client.writeDocument({ id })
    const which = { id, version: 1, key: 'users' as const }

    script.say(new Error('overloaded'))
    await expect(bob.client.fixPart({ ...which, seen: '', correction: 'Dani is missing' })).rejects.toThrow('Try again')
    expect(await part(bob, id, 'users')).toMatchObject({ draft: 'Dani is missing' })
    expect(await documentFor(bob, id)).toMatchObject({ updating: null, made: [] })

    // Something else that takes its turn isn't their correction being made.
    await db.update(schema.interview).set({ busyUntil: new Date(Date.now() + 60_000) })
    expect(await documentFor(bob, id)).toMatchObject({ updating: null })
    // Sent again with more to say: turned away for now, but kept.
    const more = { ...which, seen: 'Dani is missing', correction: 'Dani and Lee' }
    await expect(bob.client.fixPart(more)).rejects.toThrow('Still working')
    expect(await part(bob, id, 'users')).toMatchObject({ draft: 'Dani and Lee' })
    expect(await documentFor(bob, id)).toMatchObject({ updating: null })
    await db.update(schema.interview).set({ busyUntil: null })

    // The words are gone once used, even when only another part had to change.
    script.say(rewrite([{ key: 'goals', lines: [{ label: '', text: 'Help Dani and Lee' }] }]))
    await bob.client.fixPart(more)
    expect(await documentFor(bob, id)).toMatchObject({ updating: null, made: [expect.any(String)] })
    expect(await part(bob, id, 'users')).toMatchObject({ draft: '', revision: 1 })
    expect(await part(bob, id, 'goals')).toMatchObject({ revision: 2 })
  })

  it('keeps what was typed while an earlier correction was being made', async () => {
    const { id, bob } = await interviewed()
    script.say(written())
    await bob.client.writeDocument({ id })
    const which = { id, version: 1, key: 'users' as const }
    const model = script.model
    const { respond } = model
    model.respond = async (request) => {
      // Someone who reloads now finds their words, and that it's under way.
      const updating = { key: 'users', words: 'Dani is missing' }
      expect(await documentFor(bob, id)).toMatchObject({ updating })
      expect(await part(bob, id, 'users')).toMatchObject({ draft: 'Dani is missing' })
      await bob.client.saveCorrection({ ...which, seen: 'Dani is missing', draft: '' })
      expect(await documentFor(bob, id)).toMatchObject({ updating })
      await bob.client.saveCorrection({ ...which, seen: '', draft: 'And Lee' })
      return respond(request)
    }
    script.say(rewrite([{ key: 'users', lines: [{ label: 'Dani', text: 'Takes phone orders' }] }]))
    await bob.client.fixPart({ ...which, seen: '', correction: 'Dani is missing' })
    expect(await part(bob, id, 'users')).toMatchObject({ revision: 2, draft: 'And Lee' })
    expect(await documentFor(bob, id)).toMatchObject({ updating: null })
  })

  it('never replaces or deletes words from another tab without showing them', async () => {
    const { id, bob } = await interviewed()
    script.say(written())
    await bob.client.writeDocument({ id })
    const which = { id, version: 1, key: 'users' as const }
    await bob.client.saveCorrection({ ...which, seen: '', draft: 'First' })
    await bob.client.saveCorrection({ ...which, seen: 'First', draft: 'Second' })

    const calls = script.requests.length
    for (const draft of ['', 'Third']) {
      await expect(bob.client.saveCorrection({ ...which, seen: 'First', draft })).rejects.toThrow('has changed since')
    }
    await expect(bob.client.fixPart({ ...which, seen: 'First', correction: 'Third' })).rejects.toThrow(
      'has changed since',
    )
    expect(script.requests).toHaveLength(calls)
    expect(await part(bob, id, 'users')).toMatchObject({ draft: 'Second' })
    // The same words again are no conflict: the first answer may have been lost.
    await bob.client.saveCorrection({ ...which, seen: 'First', draft: 'Second' })
  })

  it('brings an unfinished correction into the version the next round ends in', async () => {
    const { id, bob, owner } = await interviewed()
    script.say(written())
    await bob.client.writeDocument({ id })
    const which = { id, version: 1, key: 'users' as const }
    await bob.client.saveCorrection({ ...which, seen: '', draft: 'Dani is missing' })
    await owner.owner.reopen({ id })
    // They were typing when it was opened again.
    await bob.client.saveCorrection({ ...which, key: 'goals', seen: '', draft: 'Fewer calls' })

    script.say(reply([ask('What is new?')]), written(), written())
    await bob.client.start({ id })
    await bob.client.finish({ id })
    await expect(bob.client.saveCorrection({ ...which, seen: '', draft: 'x' })).rejects.toThrow('moved on')
    // An update that was cut short left its own copy of their words.
    const fixing = { id: randomUUID(), run: randomUUID(), key: 'users' as const, words: 'Dani is missing', until: 0 }
    await db.update(schema.prd).set({ fixing })

    // The owner can be told that writing it failed, but not what the client typed.
    await db.execute(sql`alter table prd add constraint one_version check (version < 2)`)
    const error = await owner.owner.writeDocument({ id }).catch((e: Error) => e.message)
    await db.execute(sql`alter table prd drop constraint one_version`)
    expect(error).toContain('insert into "prd"')
    expect(error).not.toMatch(/Dani|Fewer calls/)

    await bob.client.writeDocument({ id })
    expect(await documentFor(bob, id)).toMatchObject({ version: 2 })
    expect(await part(bob, id, 'users')).toMatchObject({ draft: 'Dani is missing', checked: false })
    expect(await part(bob, id, 'goals')).toMatchObject({ draft: 'Fewer calls' })
    expect(await part(bob, id, 'today')).toMatchObject({ draft: '' })
    // Moved, not copied: deleting it here deletes it.
    const [first] = await db.select().from(schema.prd).where(eq(schema.prd.version, 1))
    expect(first).toMatchObject({ drafts: {}, fixing: null })
    expect(JSON.stringify(script.requests)).not.toMatch(/Dani is missing|Fewer calls/)
  })

  it('is never signed off and given an unfinished correction at the same moment', async () => {
    const { id, bob, owner } = await interviewed()
    script.say(written())
    await bob.client.writeDocument({ id })
    await checkAll(bob, id)
    const users = { id, version: 1, key: 'users' as const, seen: '' }
    const sign = () => owner.owner.signOff({ id, version: 1 })
    expect(await justAs(`update prd set drafts = '{"users": "Wait"}'`, sign)).toContain('hasn’t checked every part')
    expect(await part(bob, id, 'users')).toMatchObject({ draft: 'Wait' })

    await bob.client.saveCorrection({ ...users, seen: 'Wait', draft: '' })
    const keep = () => bob.client.saveCorrection({ ...users, draft: 'Wait' })
    expect(await justAs('update prd set signed_off_at = now()', keep)).toContain('signed off')
    expect(await part(bob, id, 'users')).toMatchObject({ draft: '' })
  })

  it('leaves nothing of a correction that is deleted after its update was cut short', async () => {
    const { id, bob } = await interviewed()
    script.say(written())
    await bob.client.writeDocument({ id })
    const words = 'Dani is missing'
    const fixing = { id: randomUUID(), run: randomUUID(), key: 'users' as const, words, until: Date.now() - 1 }
    await db.update(schema.prd).set({ drafts: { users: words }, fixing })
    await bob.client.saveCorrection({ id, version: 1, key: 'users', seen: words, draft: '' })
    expect(JSON.stringify(await db.select().from(schema.prd))).not.toContain('Dani')
  })

  it('makes a correction once, though it is sent again', async () => {
    const { id, bob } = await interviewed()
    script.say(written())
    await bob.client.writeDocument({ id })
    const which = { id, version: 1, seen: '', correction: 'Leave out the last line' }
    const users = { ...which, key: 'users' as const, sent: randomUUID() }
    // Another tab says the same of another part, and its turn comes second.
    const goals = { ...which, key: 'goals' as const, sent: randomUUID() }
    const { respond } = script.model
    script.model.respond = async (request) => {
      await expect(bob.client.fixPart(users)).rejects.toThrow('Still working')
      // Turning the second one away doesn't hide the first.
      expect(await documentFor(bob, id)).toMatchObject({ updating: { key: 'users' } })
      return respond(request)
    }
    script.say(rewrite([{ key: 'users', lines: [{ label: 'Dani', text: 'Takes phone orders' }] }]))
    await bob.client.fixPart(users)
    script.model.respond = respond
    const calls = script.requests.length
    expect(await bob.client.fixPart(users)).toMatchObject({ made: [users.sent], updating: null })
    expect(script.requests).toHaveLength(calls)
    expect(await part(bob, id, 'users')).toMatchObject({ draft: '', revision: 2 })

    // Nor is it kept for later by a page that never heard it was made.
    await bob.client.saveCorrection({
      id,
      version: 1,
      key: 'users',
      seen: '',
      sent: users.sent,
      draft: which.correction,
    })
    expect(await part(bob, id, 'users')).toMatchObject({ draft: '' })

    script.say(rewrite([{ key: 'goals', lines: [{ label: '', text: 'Fewer mistakes' }] }]))
    expect(await bob.client.fixPart(goals)).toMatchObject({ made: [users.sent, goals.sent] })
    expect(await part(bob, id, 'goals')).toMatchObject({ draft: '', revision: 2 })
  })

  it('says which correction is being made when two were sent together', async () => {
    const { id, bob } = await interviewed()
    script.say(written())
    await bob.client.writeDocument({ id })
    // The other was sent first, but this one got its turn.
    const fixing = {
      id: randomUUID(),
      run: randomUUID(),
      key: 'goals' as const,
      words: 'The other',
      until: Date.now() + 60_000,
    }
    await db.update(schema.prd).set({ fixing })
    const { respond } = script.model
    script.model.respond = async (request) => {
      expect(await documentFor(bob, id)).toMatchObject({ updating: { key: 'users', words: 'This one' } })
      return respond(request)
    }
    script.say(rewrite([{ key: 'users', lines: [{ label: 'Dani', text: 'Takes phone orders' }] }]))
    await bob.client.fixPart({ id, version: 1, key: 'users', seen: '', correction: 'This one' })
    expect(await documentFor(bob, id)).toMatchObject({ updating: null, made: [expect.any(String)] })
  })

  it('isn’t made to a part that was rewritten since it was on their screen', async () => {
    const { id, bob } = await interviewed()
    script.say(written())
    await bob.client.writeDocument({ id })
    const which = { id, version: 1, key: 'users' as const, seen: '', revision: 1 }
    const lines = [{ label: 'Dani', text: 'Takes phone orders' }]
    script.say(rewrite([{ key: 'users', lines }]))
    const first = { ...which, correction: 'Only Dani', sent: randomUUID() }
    await bob.client.fixPart(first)

    const calls = script.requests.length
    const second = { ...which, correction: 'Remove the second one' }
    await expect(bob.client.fixPart(second)).rejects.toThrow('This part has changed since')
    expect(script.requests).toHaveLength(calls)
    expect(await part(bob, id, 'users')).toMatchObject({ revision: 2, draft: 'Remove the second one' })
    expect(await documentFor(bob, id)).toMatchObject({ updating: null })
    // One already made is no mistake, though its part has changed: it changed it.
    expect(await bob.client.fixPart(first)).toMatchObject({ made: [first.sent] })

    script.say(rewrite([{ key: 'users', lines: [{ label: 'Lee', text: 'Takes phone orders' }] }]))
    await bob.client.fixPart({ ...second, seen: second.correction, revision: 2 })
    expect(await part(bob, id, 'users')).toMatchObject({ revision: 3, draft: '' })
  })

  it('can’t be called right just as a correction is saved in another tab', async () => {
    const { id, bob } = await interviewed()
    script.say(written())
    await bob.client.writeDocument({ id })
    const check = () => bob.client.checkPart({ id, version: 1, key: 'users', revision: 1 })
    const said = await justAs(`update prd set drafts = '{"users": "Dani is missing"}'`, check)
    expect(said).toContain('Finish it or delete it')
    expect(await part(bob, id, 'users')).toMatchObject({ checked: false, draft: 'Dani is missing' })
  })

  it('works as before for a page opened before corrections were kept', async () => {
    const { id, bob } = await interviewed()
    script.say(written())
    await bob.client.writeDocument({ id })
    const which = { id, version: 1, key: 'users' as const }
    script.say(new Error('overloaded'))
    await expect(bob.client.fixPart({ ...which, correction: 'Dani' })).rejects.toThrow('Try again')
    // It couldn't show a kept one, so nothing is left to stop them confirming.
    expect(await part(bob, id, 'users')).toMatchObject({ draft: '' })
    script.say(rewrite([{ key: 'users', lines: [{ label: 'Dani', text: 'Takes phone orders' }] }]))
    await bob.client.fixPart({ ...which, correction: 'Dani takes the phone' })
    await bob.client.checkPart({ ...which, revision: 2 })
    expect(await part(bob, id, 'users')).toMatchObject({ checked: true })
  })

  it('gets a second version when the owner reopens the project', async () => {
    const { id, bob, owner } = await interviewed()
    await expect(owner.owner.reopen({ id })).rejects.toThrow('Write this version first')
    script.say(written())
    await owner.owner.writeDocument({ id })

    await owner.owner.reopen({ id })
    expect(await bob.client.interview({ id })).toMatchObject({ stage: 'paused', round: 2 })
    expect(await bob.client.document({ id })).toMatchObject({ stage: 'none' })

    script.say(reply([ask('What is new?')]))
    expect(await bob.client.start({ id })).toMatchObject({ stage: 'question', question: 'What is new?' })
    const brief = JSON.stringify(script.requests.at(-1)!.messages)
    expect(brief).toContain('another round')
    expect(brief).toContain('About problem')
    expect(brief).toContain('since version 1')

    await bob.client.finish({ id })
    // The client took the morning list out of version 1, so it mustn't be added back.
    script.say(written({ goals: [{ label: '', text: 'And cakes' }] }))
    await bob.client.writeDocument({ id })
    expect(await documentFor(bob, id)).toMatchObject({ version: 2 })
    expect((await part(bob, id, 'requirements')).lines).toEqual([{ label: 'Must have', text: 'Order online' }])
    expect(JSON.stringify(script.requests.at(-1)!.messages)).toContain('previous_document')
    expect(await owner.owner.document({ id })).toMatchObject({ versions: [1, 2], current: { version: 2 } })
    expect((await owner.owner.exportDocument({ id, version: 1 })).markdown).toContain('About goals')
  })

  it('lets the owner read a draft of an interview still going, and keeps none of it', async () => {
    const owner = await callerFor(OWNER)
    const { id } = await owner.owner.createProject({ clientEmail: BOB })
    await expect(owner.owner.draftDocument({ id })).rejects.toThrow('hasn’t started')
    expect(await owner.owner.document({ id })).toMatchObject({ interview: 'none', versions: [] })
    await owner.owner.invite({ id, fromName: 'Bill' })
    const bob = await callerFor(BOB)
    script.say(reply([ask('How do orders arrive?')]))
    await bob.client.start({ id })

    script.say(written())
    const { markdown } = await owner.owner.draftDocument({ id })
    expect(markdown).toContain('Draft from an interview that is still going')
    expect(await owner.owner.document({ id })).toMatchObject({ versions: [], current: null })
    const [row] = await db.select().from(schema.interview)
    expect(row!.costMicros).toBeGreaterThan(0)
  })

  it('is only for the project’s own people', async () => {
    const { id, bob } = await interviewed()
    script.say(written())
    await bob.client.writeDocument({ id })
    const owner = await callerFor(OWNER)
    const other = await owner.owner.createProject({ clientEmail: ANN })
    await owner.owner.invite({ id: other.id, fromName: 'Bill' })
    const ann = await callerFor(ANN)
    await expect(ann.client.document({ id })).rejects.toThrow('isn’t here')
    await expect(ann.client.checkPart({ id, version: 1, key: 'users', revision: 1 })).rejects.toThrow('isn’t here')
    await expect(ann.client.fixPart({ id, version: 1, key: 'users', correction: 'x' })).rejects.toThrow('isn’t here')
    await expect(bob.owner.exportDocument({ id, version: 1 })).rejects.toThrow()
  })
})
