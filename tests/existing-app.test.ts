import { readFileSync } from 'node:fs'
import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ensureAccounts } from '../server/accounts.js'
import { PASTED } from '../server/app-summary.js'
import { CHANGES_SYSTEM } from '../server/agent/prompt.js'
import { schema, type Db } from '../server/db/client.js'
import type { Email } from '../server/email/email.js'
import { parseEnv } from '../server/env.js'
import { LIMITS } from '../server/inputs.js'
import { appRouter } from '../server/router.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { ask, call, reply, scripted } from './scripted.js'
import { download } from './tar.js'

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
  /** What GitHub answers. */
  let github = () => download({ 'README.md': 'Bakery orders.' })

  const owner = async () => {
    const [row] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER))
    const user: SessionUser = {
      id: row!.id,
      email: row!.email,
      role: 'owner',
      twoFactorEnabled: true,
      signedInAt: new Date(),
    }
    const fetcher = (async () => github()) as unknown as typeof fetch
    return createCallerFactory(appRouter)({ user, deps: { db, env, email, model: script.model, fetch: fetcher } }).owner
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
    github = () => download({ 'README.md': 'Bakery orders.' })
    sent.length = 0
  })
  afterAll(() => pool.end())

  it('reads pasted text and files, and keeps only sources that were given', async () => {
    const id = await project()
    const app = await owner()
    await app.saveAppSources({ id, repo: '', pasted: 'Customers order online. Private remark.' })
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
    await app.saveAppSources({ id, repo: '', pasted: 'Orders.' })
    await read(id)
    expect(JSON.stringify(script.requests[0])).not.toContain('pays late')
  })

  it('needs something to read, and keeps the old summary when a reading fails', async () => {
    const id = await project()
    const app = await owner()
    await expect(app.readApp({ id })).rejects.toThrow('Paste some text, add a link or add a file first.')
    await app.saveAppSources({ id, repo: '', pasted: 'Orders.' })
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
    await app.saveAppSources({ id, repo: '', pasted: 'Orders.' })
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
    await app.saveAppSources({ id, repo: '', pasted: 'Orders.' })
    const found = await read(id)
    await app.answerAppMismatch({ id, mismatchId: found.summary!.mismatches[0]!.id, built: false })
    const after = await app.app({ id })
    expect(after.summary!.lines).toHaveLength(2)
    expect(after.summary!.mismatches[0]!.answer).toBe('not_built')
  })

  it('keeps a reading where everything is still in doubt', async () => {
    const id = await project()
    const app = await owner()
    await app.saveAppSources({ id, repo: '', pasted: 'A daily limit, not built yet?' })
    script.say(reply([call('write_app_summary', { lines: [], mismatches: summary.mismatches })]))
    await app.readApp({ id })
    const found = await app.app({ id })
    expect(found.summary!.lines).toEqual([])
    await app.answerAppMismatch({ id, mismatchId: found.summary!.mismatches[0]!.id, built: true })
    expect((await app.app({ id })).summary!.lines).toHaveLength(1)
  })

  it('reads a linked repository as the code', async () => {
    const id = await project()
    const app = await owner()
    await app.saveAppSources({ id, pasted: '', repo: 'https://github.com/rosa/bakery.git' })
    expect((await app.app({ id })).repo).toBe('rosa/bakery')
    await read(id)
    const asked = JSON.stringify(script.requests[0]!.messages)
    expect(asked).toContain('The code')
    expect(asked).toContain('Bakery orders.')
    await expect(app.saveAppSources({ id, pasted: '', repo: 'https://example.com/x' })).rejects.toThrow()
  })

  it('says when a repository can’t be opened, and can go on without it', async () => {
    const id = await project()
    const app = await owner()
    await app.saveAppSources({ id, pasted: 'Orders.', repo: 'rosa/private' })
    github = () => new Response('', { status: 404 })
    await expect(app.readApp({ id })).rejects.toMatchObject({
      code: 'UNPROCESSABLE_CONTENT',
      message: expect.stringContaining('We couldn’t open github.com/rosa/private.'),
    })
    expect((await app.app({ id })).reading).toBe(false)
    expect(script.requests).toHaveLength(0)
    script.say(reply([call('write_app_summary', summary)]))
    await app.readApp({ id, skipRepo: true })
    expect(JSON.stringify(script.requests[0]!.messages)).not.toContain('The code')
    expect((await app.app({ id })).summary).not.toBeNull()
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

  it('can’t invite before the summary is checked, and is closed to new-app projects', async () => {
    const id = await project()
    const app = await owner()
    await expect(app.invite({ id, fromName: 'Bill' })).rejects.toThrow('what the app does today is right')
    expect(sent).toHaveLength(0)
    const plain = await project('new')
    await expect(app.app({ id: plain })).rejects.toThrow('for a new app')
    await expect(app.saveAppSources({ id: plain, pasted: 'x', repo: '' })).rejects.toThrow('for a new app')
  })

  const rosa = async () => {
    const [row] = await db.select().from(schema.user).where(eq(schema.user.email, 'rosa@example.com'))
    const user: SessionUser = {
      id: row!.id,
      email: row!.email,
      role: 'client',
      twoFactorEnabled: false,
      signedInAt: new Date(),
    }
    return createCallerFactory(appRouter)({ user, deps: { db, env, email, model: script.model } }).client
  }

  /** A checked summary, with Rosa invited to it. */
  const invited = async () => {
    const id = await project()
    const app = await owner()
    await app.saveAppSources({ id, repo: '', pasted: 'Private remark.' })
    const found = await read(id)
    const [mismatch] = found.summary!.mismatches
    await app.answerAppMismatch({ id, mismatchId: mismatch!.id, built: false })
    await app.confirmApp({ id, revision: (await app.app({ id })).revision })
    await app.invite({ id, fromName: 'Bill' })
    return id
  }

  const sentToModel = () => JSON.stringify(script.requests.at(-1))

  it('asks the client about changes only, from the lines the owner last said were right', async () => {
    const id = await invited()
    expect(sent.at(-1)!.text).toContain('what you’d change in your app')

    // A line added and not yet confirmed stays with the owner.
    await (await owner()).addAppLine({ id, section: 'can', text: 'Not read back yet.' })
    const client = await rosa()
    const intro = await client.interview({ id })
    expect(intro).toMatchObject({
      stage: 'intro',
      kind: 'changes',
      app: [
        { section: 'can', text: 'Customers order bread online.' },
        { section: 'keeps', text: 'Orders and breads.' },
      ],
    })
    expect(Object.keys((intro as { app: object[] }).app[0]!).sort()).toEqual(['section', 'text'])

    script.say(reply([ask('What works well today?')]))
    const view = await client.start({ id })
    expect(view).toMatchObject({ stage: 'question', progress: { total: 3, current: 'What works, and should stay' } })
    const request = script.requests.at(-1)!
    expect(request.system).toBe(CHANGES_SYSTEM)
    expect(sentToModel()).toContain('Customers order bread online.')
    for (const unseen of ['Private remark', 'Not read back yet', 'made-up.pdf', 'Orders stop at 40']) {
      expect(sentToModel()).not.toContain(unseen)
    }
  })

  const listed = reply([
    call('write_change_list', {
      changes: [
        { label: 'New', text: 'Add a phone order yourself.', refs: ['f1'] },
        { label: 'Fix', text: 'Show late changes on the list.', refs: [] },
        { label: 'Change', text: 'Print the list on one page.', refs: [] },
      ],
      keep: [{ label: '', text: 'Ordering online.' }],
      privacy: [],
      open: [],
    }),
  ])

  it('ends in a ranked list the client orders, confirms once, and the owner signs off', async () => {
    const id = await invited()
    const client = await rosa()
    script.say(reply([ask('What gets in the way?')]))
    await client.start({ id })
    await client.finish({ id })
    script.say(listed)
    const written = await client.writeDocument({ id })
    if (written.stage !== 'written') throw new Error(written.stage)
    expect(written.kind).toBe('changes')
    expect(written.parts.map((p) => p.key)).toEqual(['changes', 'keep', 'privacy', 'open'])
    const lines = written.parts[0]!.lines

    await expect(client.orderChanges({ id, version: 1, lines: lines.slice(1) })).rejects.toThrow('list has changed')
    const moved = [lines[2]!, lines[0]!, lines[1]!]
    const ordered = await client.orderChanges({ id, version: 1, lines: moved })
    if (ordered.stage !== 'written') throw new Error(ordered.stage)
    expect(ordered.parts[0]!.lines.map((l) => l.text)).toEqual(moved.map((l) => l.text))

    // A yes to the order as it was before the move counts for nothing.
    const as = (parts: typeof ordered.parts) => parts.map(({ key, revision }) => ({ key, revision }))
    await expect(client.checkList({ id, version: 1, parts: as(written.parts) })).rejects.toThrow('list has changed')
    const app = await owner()
    await expect(app.signOff({ id, version: 1 })).rejects.toThrow('hasn’t checked every part')
    const checked = await client.checkList({ id, version: 1, parts: as(ordered.parts) })
    expect(checked).toMatchObject({
      parts: [{ checked: true }, { checked: true }, { checked: true }, { checked: true }],
    })
    expect(sent.at(-1)!.text).toContain('confirmed the list of changes')

    await app.signOff({ id, version: 1 })
    // What the owner confirms later isn't what this list was written against.
    await app.addAppLine({ id, section: 'can', text: 'Added after signing.' })
    await app.confirmApp({ id, revision: (await app.app({ id })).revision })
    const { markdown } = await app.exportDocument({ id, version: 1 })
    expect(markdown).not.toContain('Added after signing')
    expect(markdown).toContain('# Bakery: changes')
    expect(markdown).toContain('## What it does today')
    expect(markdown).toContain('1. **Change:** Print the list on one page.\n2. **New:** Add a phone order yourself.')
    expect(markdown).not.toContain('Private remark')
  })

  it('changes the list by a correction, and keeps each line saying what it is', async () => {
    const id = await invited()
    const client = await rosa()
    script.say(reply([ask('What gets in the way?')]))
    await client.start({ id })
    await client.finish({ id })
    script.say(listed)
    await client.writeDocument({ id })
    script.say(
      reply([call('rewrite_parts', { parts: [{ key: 'changes', lines: [{ label: '', text: 'Text me.' }] }] })]),
    )
    const fixed = await client.fixPart({ id, version: 1, key: 'changes', correction: 'Only texts matter.' })
    if (fixed.stage !== 'written') throw new Error(fixed.stage)
    expect(fixed.parts[0]!.lines).toEqual([{ label: 'Change', text: 'Text me.', changed: true }])
    await expect(client.fixPart({ id, version: 1, key: 'goals', correction: 'x' })).rejects.toThrow('moved on')
    await expect(client.saveCorrection({ id, version: 1, key: 'goals', seen: '', draft: 'x' })).rejects.toThrow(
      'moved on',
    )
    // Only the list has somewhere on the page to finish one.
    const calls = script.requests.length
    await expect(client.fixPart({ id, version: 1, key: 'keep', correction: 'x' })).rejects.toThrow('moved on')
    expect(script.requests).toHaveLength(calls)
    await expect(client.saveCorrection({ id, version: 1, key: 'keep', seen: '', draft: 'x' })).rejects.toThrow(
      'moved on',
    )

    // The one yes waits for a correction that isn't finished.
    const kept = await client.saveCorrection({ id, version: 1, key: 'changes', seen: '', draft: 'And call' })
    if (kept.stage !== 'written') throw new Error(kept.stage)
    const seen = { id, version: 1, parts: kept.parts.map(({ key, revision }) => ({ key, revision })) }
    await expect(client.checkList(seen)).rejects.toThrow('Finish it or delete it')
    await client.saveCorrection({ id, version: 1, key: 'changes', seen: 'And call', draft: '' })
    const agreed = await client.checkList(seen)
    if (agreed.stage !== 'written') throw new Error(agreed.stage)
    expect(agreed.parts.every((p) => p.checked)).toBe(true)
  })

  it('gives a summary confirmed before the upgrade to the client', async () => {
    const id = await project()
    await (await owner()).saveAppSources({ id, repo: '', pasted: 'Orders.' })
    const found = await read(id)
    await db.update(schema.existingApp).set({ checkedAt: new Date() }).where(eq(schema.existingApp.projectId, id))
    const migration = readFileSync('drizzle/0013_list_app.sql', 'utf8')
    await db.execute(sql.raw(migration.split('--> statement-breakpoint')[1]!))
    const [row] = await db.select().from(schema.existingApp).where(eq(schema.existingApp.projectId, id))
    expect(row!.checked).toEqual(found.summary!.lines.map(({ section, text }) => ({ section, text })))
  })
})
