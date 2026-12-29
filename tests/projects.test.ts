import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ensureAccounts } from '../server/accounts.js'
import { createAuth } from '../server/auth.js'
import { schema, type Db } from '../server/db/client.js'
import type { Email } from '../server/email/email.js'
import { parseEnv } from '../server/env.js'
import { agentContext } from '../server/projects.js'
import { appRouter } from '../server/router.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'

const url = process.env.DATABASE_URL
const ORIGIN = 'http://localhost:5173'
const OWNER = 'owner@example.com'
const BOB = 'bob@example.com'
const ANN = 'ann@example.com'

// Needs Postgres, like the sign-in tests.
describe.skipIf(!url)('projects and invitations', () => {
  const pool = new pg.Pool({ connectionString: url })
  const db = drizzle({ client: pool, schema }) as unknown as Db
  const sent: Email[] = []
  let failEmail = false
  let holdNext: Promise<void> | null = null
  const env = parseEnv({ DATABASE_URL: url, BETTER_AUTH_SECRET: 'x'.repeat(40), OWNER_EMAIL: OWNER })
  const email = {
    send: async (e: Email) => {
      if (failEmail) throw new Error('refused')
      sent.push(e)
      const wait = holdNext
      holdNext = null
      await wait
    },
  }
  const auth = createAuth({ db, env, email })

  const callerFor = async (address: string) => {
    const [row] = await db.select().from(schema.user).where(eq(schema.user.email, address))
    const user: SessionUser = {
      id: row!.id,
      email: row!.email,
      role: row!.role,
      twoFactorEnabled: row!.role === 'owner',
      signedInAt: new Date(),
    }
    return createCallerFactory(appRouter)({ user, deps: { db, env, email } })
  }
  const stranger = () => createCallerFactory(appRouter)({ user: null, deps: { db, env, email } })

  const newProject = async (name: string, clientName: string, clientEmail: string) => {
    const owner = await callerFor(OWNER)
    const { id } = await owner.owner.createProject({ name, clientName, clientEmail })
    return id
  }
  const invite = async (id: string) => {
    await (await callerFor(OWNER)).owner.invite({ id, fromName: 'Bill' })
    return sent.at(-1)!.text.match(/\/invite#(\S+)/)![1]!
  }
  const accept = (token: string, origin = ORIGIN) =>
    auth.handler(
      new Request(`${ORIGIN}/api/auth/invitation/accept`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ token }),
      }),
    )
  const signedInAs = async (response: Response) => {
    const cookie = response.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')
    return (await auth.api.getSession({ headers: new Headers({ cookie }) }))?.user.email
  }

  beforeAll(async () => {
    await migrate(drizzle({ client: pool }), { migrationsFolder: 'drizzle' })
  })
  beforeEach(async () => {
    await db.execute(sql`truncate "user", verification, rate_limit, project cascade`)
    await ensureAccounts(db, { OWNER_EMAIL: OWNER })
    sent.length = 0
    failEmail = false
    holdNext = null
  })
  afterAll(() => pool.end())

  it('emails an invitation that signs the client in once', async () => {
    const id = await newProject('Bakery orders', 'Bob', 'Bob@Example.com')
    expect(sent).toHaveLength(0)
    const token = await invite(id)
    expect(sent.at(-1)!.to).toBe(BOB)
    expect(await stranger().invitation({ token })).toEqual({
      projectName: 'Bakery orders',
      about: '',
      kind: 'new',
      ownerName: 'Bill',
    })

    const first = await accept(token)
    expect(await first.clone().json()).toEqual({ projectId: id })
    expect(await signedInAs(first)).toBe(BOB)

    const second = await accept(token)
    expect(second.status).toBe(400)
    expect(await signedInAs(second)).toBeUndefined()
    expect(await stranger().invitation({ token })).toBeNull()
  })

  it('refuses a press that came from another site', async () => {
    const token = await invite(await newProject('Bakery orders', 'Bob', BOB))
    const response = await accept(token, 'https://elsewhere.example')
    expect(response.status).toBe(403)
    expect(await signedInAs(response)).toBeUndefined()
    expect((await accept(token)).status).toBe(200)
  })

  it('stores only a hash of the token', async () => {
    const token = await invite(await newProject('Bakery orders', 'Bob', BOB))
    const [row] = await db.select().from(schema.invitation)
    expect(row!.tokenHash).not.toContain(token)
  })

  it('refuses an expired link and a replaced one', async () => {
    const id = await newProject('Bakery orders', 'Bob', BOB)
    const first = await invite(id)
    const second = await invite(id)
    expect((await accept(first)).status).toBe(400)
    await db.update(schema.invitation).set({ expiresAt: new Date(Date.now() - 1000) })
    expect((await accept(second)).status).toBe(400)
  })

  it('lets an invited client reach their own project and no other', async () => {
    const bakery = await newProject('Bakery orders', 'Bob', BOB)
    const theatre = await newProject('Theatre seats', 'Ann', ANN)
    await invite(bakery)
    await invite(theatre)
    const bob = await callerFor(BOB)
    expect((await bob.client.projects()).map((p) => p.id)).toEqual([bakery])
    await expect(bob.client.project({ id: bakery })).resolves.toMatchObject({ name: 'Bakery orders' })
    await expect(bob.client.project({ id: theatre })).rejects.toThrow('isn’t here')
    await expect(bob.owner.project({ id: bakery })).rejects.toThrow('FORBIDDEN')
    await expect(stranger().client.projects()).rejects.toThrow('UNAUTHORIZED')
  })

  it('keeps a project closed until its invitation is sent', async () => {
    await invite(await newProject('Bakery orders', 'Bob', BOB))
    const second = await newProject('Second idea', 'Bob', BOB)
    const bob = await callerFor(BOB)
    expect(await bob.client.projects()).toHaveLength(1)
    await expect(bob.client.project({ id: second })).rejects.toThrow('isn’t here')
  })

  it('leaves the project closed when the email fails', async () => {
    const id = await newProject('Bakery orders', 'Bob', BOB)
    failEmail = true
    await expect(invite(id)).rejects.toThrow('didn’t send')
    expect(await (await callerFor(BOB)).client.projects()).toHaveLength(0)
  })

  it('keeps the earlier link when a new invitation fails to send', async () => {
    const id = await newProject('Bakery orders', 'Bob', BOB)
    const first = await invite(id)
    failEmail = true
    await expect(invite(id)).rejects.toThrow('didn’t send')
    expect(await db.select().from(schema.invitation)).toHaveLength(1)
    expect((await accept(first)).status).toBe(200)
  })

  it.each(['first', 'second'])(
    'keeps the newer link when the %s of two overlapping sends finishes last',
    async (last) => {
      const id = await newProject('Bakery orders', 'Bob', BOB)
      const owner = await callerFor(OWNER)
      // Starts a send and waits until its email is in flight.
      const start = async () => {
        let finish!: () => void
        holdNext = new Promise<void>((resolve) => (finish = resolve))
        const before = sent.length
        const done = owner.owner.invite({ id, fromName: 'Bill' })
        await vi.waitFor(() => expect(sent.length).toBe(before + 1))
        return { token: sent.at(-1)!.text.match(/\/invite#(\S+)/)![1]!, finish: () => (finish(), done) }
      }
      const first = await start()
      const second = await start()
      for (const send of last === 'first' ? [second, first] : [first, second]) await send.finish()
      expect((await accept(first.token)).status).toBe(400)
      expect((await accept(second.token)).status).toBe(200)
    },
  )

  it('notes when the client first opens the project', async () => {
    const id = await newProject('Bakery orders', 'Bob', BOB)
    await invite(id)
    const owner = await callerFor(OWNER)
    expect((await owner.owner.project({ id })).project.openedAt).toBeNull()
    await (await callerFor(BOB)).client.project({ id })
    expect((await owner.owner.project({ id })).project.openedAt).toBeInstanceOf(Date)
  })

  it('takes a project away from the old address when the address changes', async () => {
    const id = await newProject('Bakery orders', 'Bob', BOB)
    const token = await invite(id)
    const bob = await callerFor(BOB)
    await (await callerFor(OWNER)).owner.updateProject({ id, clientName: 'Ann', clientEmail: ANN, name: '', about: '' })
    await expect(bob.client.project({ id })).rejects.toThrow('isn’t here')
    expect((await accept(token)).status).toBe(400)
  })

  it('never invites or signs in the owner', async () => {
    await expect(newProject('Mine', 'Me', OWNER)).rejects.toThrow('your own owner address')
    const token = await invite(await newProject('Bakery orders', 'Bob', BOB))
    await db.update(schema.user).set({ role: 'owner' }).where(eq(schema.user.email, BOB))
    const response = await accept(token)
    expect(response.ok).toBe(false)
    expect(await signedInAs(response)).toBeUndefined()
  })

  it('needs only an address, and the invitation still reads well', async () => {
    const owner = await callerFor(OWNER)
    const { id } = await owner.owner.createProject({ clientEmail: BOB })
    const token = await invite(id)
    const { subject, text } = sent.at(-1)!
    expect(subject).toBe('Bill invited you to chat about your software project')
    expect(text.startsWith('Hi,\n\nBill is inviting you to chat with an AI agent about your software project')).toBe(
      true,
    )
    expect(text).not.toContain('Project:')
    expect(text).not.toContain('describes it')
    expect(text).not.toContain('\n\n\n')
    expect(await signedInAs(await accept(token))).toBe(BOB)
    await expect((await callerFor(BOB)).client.project({ id })).resolves.toMatchObject({ name: '', clientName: '' })
  })

  it('puts the details the owner gave into the invitation', async () => {
    const owner = await callerFor(OWNER)
    const { id } = await owner.owner.createProject({ clientEmail: BOB })
    const details = { clientEmail: BOB, clientName: 'Bob', name: 'Bakery orders', about: 'Taking cake orders online.' }
    await owner.owner.updateProject({ id, ...details })
    const token = await invite(id)
    const { subject, text } = sent.at(-1)!
    expect(subject).toBe('Bill invited you to chat about Bakery orders')
    expect(text).toContain('Hi Bob,')
    expect(text).toContain('Project: Bakery orders')
    expect(text).toContain('How Bill describes it: Taking cake orders online.')
    expect(await stranger().invitation({ token })).toEqual({
      projectName: 'Bakery orders',
      about: 'Taking cake orders online.',
      kind: 'new',
      ownerName: 'Bill',
    })
    expect(await agentContext(db, id)).toMatchObject({ about: 'Taking cake orders online.' })
  })

  it('still needs a real address', async () => {
    const owner = await callerFor(OWNER)
    await expect(owner.owner.createProject({ clientEmail: '' })).rejects.toThrow('Enter an email address')
  })

  it('keeps private notes away from the agents and every note away from the client', async () => {
    const id = await newProject('Bakery orders', 'Bob', BOB)
    const owner = await callerFor(OWNER)
    await owner.owner.addNote({ id, title: 'From email', body: 'Sells bread', private: false })
    await owner.owner.addNote({ id, title: 'Budget', body: 'Keep this to myself', private: true })
    await owner.owner.addTopic({ id, text: 'Pickup times' })
    expect(await agentContext(db, id)).toEqual({
      name: 'Bakery orders',
      about: '',
      notes: [{ title: 'From email', body: 'Sells bread' }],
      topics: ['Pickup times'],
    })
    await invite(id)
    const seen = JSON.stringify(await (await callerFor(BOB)).client.project({ id }))
    expect(seen).not.toContain('bread')
    expect(seen).not.toContain('myself')
    expect(sent.at(-1)!.text).not.toContain('myself')
  })

  it('deletes a project with what is in it and the client’s sign-in', async () => {
    const id = await newProject('Bakery orders', 'Bob', BOB)
    const theatre = await newProject('Theatre seats', 'Ann', ANN)
    const owner = await callerFor(OWNER)
    await owner.owner.addNote({ id, title: '', body: 'Sells bread', private: false })
    await owner.owner.addTopic({ id, text: 'Pickup times' })
    const token = await invite(id)
    const signedIn = await accept(token)
    await owner.owner.deleteProject({ id })
    await expect(owner.owner.project({ id })).rejects.toThrow('isn’t here')
    expect((await owner.owner.projects()).map((p) => p.id)).toEqual([theatre])
    for (const table of [schema.projectNote, schema.projectTopic, schema.invitation]) {
      expect(await db.select().from(table)).toHaveLength(0)
    }
    expect(await db.select().from(schema.user).where(eq(schema.user.email, BOB))).toHaveLength(0)
    expect(await signedInAs(signedIn)).toBeUndefined()
  })

  it('keeps a client’s sign-in that another project uses', async () => {
    const bakery = await newProject('Bakery orders', 'Bob', BOB)
    const second = await newProject('Second idea', 'Bob', BOB)
    await invite(bakery)
    const owner = await callerFor(OWNER)
    // Not invited yet, but it has their address.
    await owner.owner.deleteProject({ id: bakery })
    expect(await db.select().from(schema.user).where(eq(schema.user.email, BOB))).toHaveLength(1)
    await owner.owner.deleteProject({ id: second })
    expect(await db.select().from(schema.user).where(eq(schema.user.email, BOB))).toHaveLength(0)
    expect(await db.select().from(schema.user).where(eq(schema.user.email, OWNER))).toHaveLength(1)
  })

  it('lets only the owner delete a project', async () => {
    const id = await newProject('Bakery orders', 'Bob', BOB)
    await invite(id)
    await expect((await callerFor(BOB)).owner.deleteProject({ id })).rejects.toThrow('FORBIDDEN')
    await expect(stranger().owner.deleteProject({ id })).rejects.toThrow('UNAUTHORIZED')
    expect((await (await callerFor(OWNER)).owner.projects()).map((p) => p.id)).toEqual([id])
  })

  it('will not touch a note through another project', async () => {
    const bakery = await newProject('Bakery orders', 'Bob', BOB)
    const theatre = await newProject('Theatre seats', 'Ann', ANN)
    const owner = await callerFor(OWNER)
    await owner.owner.addNote({ id: bakery, title: '', body: 'Sells bread', private: true })
    const [note] = (await owner.owner.project({ id: bakery })).notes
    await owner.owner.removeNote({ id: theatre, noteId: note!.id })
    await owner.owner.setNotePrivate({ id: theatre, noteId: note!.id, private: false })
    expect((await owner.owner.project({ id: bakery })).notes).toMatchObject([{ private: true }])
  })
})
