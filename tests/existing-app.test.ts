import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ensureAccounts } from '../server/accounts.js'
import { PASTED } from '../server/app-summary.js'
import { schema, type Db } from '../server/db/client.js'
import type { Email } from '../server/email/email.js'
import { parseEnv } from '../server/env.js'
import { LIMITS } from '../server/inputs.js'
import { appRouter } from '../server/router.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { call, reply, scripted } from './scripted.js'

const url = process.env.DATABASE_URL
const OWNER = 'owner@example.com'

const summary = {
  lines: [
    { section: 'can', text: 'Customers order bread online.', from: [PASTED, 'made-up.pdf'] },
    { section: 'keeps', text: 'Orders and breads.', from: ['orders.csv'] },
  ],
  mismatches: [{ section: 'can', text: 'The notes disagree about a daily limit.', claim: 'Orders stop at 40.' }],
}

// Needs Postgres, like the sign-in tests.
describe.skipIf(!url)('changes to an app that exists', () => {
  const pool = new pg.Pool({ connectionString: url })
  const db = drizzle({ client: pool, schema }) as unknown as Db
  const sent: Email[] = []
  const env = parseEnv({ DATABASE_URL: url, BETTER_AUTH_SECRET: 'x'.repeat(40), OWNER_EMAIL: OWNER })
  const email = { send: async (e: Email) => void sent.push(e) }
  let script = scripted()

  const owner = async () => {
    const [row] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER))
    const user: SessionUser = {
      id: row!.id,
      email: row!.email,
      role: 'owner',
      twoFactorEnabled: true,
      signedInAt: new Date(),
    }
    return createCallerFactory(appRouter)({ user, deps: { db, env, email, model: script.model } }).owner
  }
  const project = async (kind: 'new' | 'changes' = 'changes') =>
    (await (await owner()).createProject({ clientEmail: 'rosa@example.com', name: 'Bakery', kind })).id
  const csv = { name: 'orders.csv', type: 'text/csv' as const, data: Buffer.from('bread,4').toString('base64') }
  const read = async (id: string) => {
    script.say(reply([call('write_app_summary', summary)]))
    await (await owner()).readApp({ id })
    return (await owner()).app({ id })
  }

  beforeAll(async () => {
    await migrate(drizzle({ client: pool }), { migrationsFolder: 'drizzle' })
  })
  beforeEach(async () => {
    await db.execute(sql`truncate table "user", "verification" cascade`)
    await ensureAccounts(db, { OWNER_EMAIL: OWNER })
    script = scripted()
    sent.length = 0
  })
  afterAll(() => pool.end())

  it('reads pasted text and files, and keeps only sources that were given', async () => {
    const id = await project()
    const app = await owner()
    await app.saveAppText({ id, pasted: 'Customers order online. Private remark.' })
    await app.addAppFile({ id, file: csv })
    const found = await read(id)

    expect(found.summary!.lines.map((l) => [l.text, l.from])).toEqual([
      ['Customers order bread online.', [PASTED]],
      ['Orders and breads.', ['orders.csv']],
    ])
    expect(found.summary!.mismatches[0]!.answer).toBe('')
    expect(found.reading).toBe(false)
    const asked = JSON.stringify(script.requests[0]!.messages)
    expect(asked).toContain('Private remark.')
    expect(asked).toContain('bread,4')
    const [row] = await db.select().from(schema.interview).where(eq(schema.interview.projectId, id))
    expect(row!.costMicros).toBeGreaterThan(0)
    // Stored sealed, not as it was sent.
    const [stored] = await db.select().from(schema.appSource)
    expect(stored!.data).not.toBe(csv.data)
  })

  it('never shows the reader the owner’s notes', async () => {
    const id = await project()
    const app = await owner()
    await app.addNote({ id, title: 'Mine', body: 'Rosa pays late.', private: false })
    await app.saveAppText({ id, pasted: 'Orders.' })
    await read(id)
    expect(JSON.stringify(script.requests[0])).not.toContain('pays late')
  })

  it('needs something to read, and keeps the old summary when a reading fails', async () => {
    const id = await project()
    const app = await owner()
    await expect(app.readApp({ id })).rejects.toThrow('Paste some text or add a file first.')
    await app.saveAppText({ id, pasted: 'Orders.' })
    const before = await read(id)
    script.say(new Error('down'))
    await expect(app.readApp({ id })).rejects.toThrow('The reading didn’t work.')
    const after = await app.app({ id })
    expect(after.summary).toEqual(before.summary)
    expect(after.reading).toBe(false)
  })

  it('confirms only what was on screen, once every mismatch is answered', async () => {
    const id = await project()
    const app = await owner()
    await app.saveAppText({ id, pasted: 'Orders.' })
    let found = await read(id)
    await expect(app.confirmApp({ id, revision: found.revision })).rejects.toThrow('Say whether each')

    const mismatchId = found.summary!.mismatches[0]!.id
    await app.answerAppMismatch({ id, mismatchId, built: true })
    await expect(app.answerAppMismatch({ id, mismatchId, built: true })).rejects.toThrow('That line has changed.')
    found = await app.app({ id })
    expect(found.summary!.lines.at(-1)!.text).toBe('Orders stop at 40.')

    await expect(app.confirmApp({ id, revision: found.revision - 1 })).rejects.toThrow('This page changed.')
    await app.confirmApp({ id, revision: found.revision })
    expect((await app.app({ id })).checkedAt).toBeInstanceOf(Date)

    // Any later change means it has to be said right again.
    const [first] = found.summary!.lines
    await app.editAppLine({ id, lineId: first!.id, text: 'People order bread.' })
    found = await app.app({ id })
    expect(found.checkedAt).toBeNull()
    expect(found.summary!.lines[0]).toMatchObject({ text: 'People order bread.', from: [] })
    await app.removeAppLine({ id, lineId: first!.id })
    await app.addAppLine({ id, section: 'connects', text: 'It emails a receipt.' })
    expect((await app.app({ id })).summary!.lines.at(-1)).toMatchObject({ section: 'connects', from: [] })
  })

  it('leaves out what isn’t built', async () => {
    const id = await project()
    const app = await owner()
    await app.saveAppText({ id, pasted: 'Orders.' })
    const found = await read(id)
    await app.answerAppMismatch({ id, mismatchId: found.summary!.mismatches[0]!.id, built: false })
    const after = await app.app({ id })
    expect(after.summary!.lines).toHaveLength(2)
    expect(after.summary!.mismatches[0]!.answer).toBe('not_built')
  })

  it('keeps a reading where everything is still in doubt', async () => {
    const id = await project()
    const app = await owner()
    await app.saveAppText({ id, pasted: 'A daily limit, not built yet?' })
    script.say(reply([call('write_app_summary', { lines: [], mismatches: summary.mismatches })]))
    await app.readApp({ id })
    const found = await app.app({ id })
    expect(found.summary!.lines).toEqual([])
    await app.answerAppMismatch({ id, mismatchId: found.summary!.mismatches[0]!.id, built: true })
    expect((await app.app({ id })).summary!.lines).toHaveLength(1)
  })

  it('limits files and tells same-named ones apart', async () => {
    const id = await project()
    const app = await owner()
    for (let i = 0; i < LIMITS.appFiles; i++) await app.addAppFile({ id, file: csv })
    await expect(app.addAppFile({ id, file: csv })).rejects.toThrow('up to 5 files')
    const { files } = await app.app({ id })
    expect(files.map((f) => f.name).slice(0, 2)).toEqual(['orders.csv', 'orders.csv (2)'])
    await app.removeAppFile({ id, fileId: files[0]!.id })
    expect((await app.app({ id })).files).toHaveLength(4)
    await expect(app.addAppFile({ id, file: { ...csv, type: 'application/pdf' } })).rejects.toThrow('isn’t what')
  })

  it('can’t invite anyone yet, and is closed to new-app projects', async () => {
    const id = await project()
    const app = await owner()
    await expect(app.invite({ id, fromName: 'Bill' })).rejects.toThrow('aren’t ready yet')
    expect(sent).toHaveLength(0)
    const plain = await project('new')
    await expect(app.app({ id: plain })).rejects.toThrow('for a new app')
    await expect(app.saveAppText({ id: plain, pasted: 'x' })).rejects.toThrow('for a new app')
  })
})
