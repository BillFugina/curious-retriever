/**
 * Puts invented projects in the throwaway database, through the same
 * procedures the screens call. Each call makes a project and client of its
 * own, so tests don't share anything they change.
 */
import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { createHmac, randomBytes } from 'node:crypto'
import pg from 'pg'
import { ensureAccounts } from '../server/accounts.js'
import { createAuth } from '../server/auth.js'
import { schema, type Db } from '../server/db/client.js'
import type { Email } from '../server/email/email.js'
import { parseEnv } from '../server/env.js'
import type { ProjectKind } from '../server/app-summary.js'
import { appRouter } from '../server/router.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { upToDate } from '../tests/page.js'
import { APP_URL, OWNER, serverEnv } from './settings.js'
import { standIn } from './stand-in.js'

function connect() {
  const values = serverEnv()
  const pool = new pg.Pool({ connectionString: values.DATABASE_URL, max: 2 })
  const db = drizzle({ client: pool, schema }) as unknown as Db
  const env = parseEnv(values)
  const sent: Email[] = []
  const email = { send: async (message: Email) => void sent.push(message) }

  const callerFor = async (address: string) => {
    const [row] = await db.select().from(schema.user).where(eq(schema.user.email, address))
    const user: SessionUser = {
      id: row!.id,
      email: row!.email,
      role: row!.role,
      twoFactorEnabled: row!.role === 'owner',
      signedInAt: new Date(),
    }
    return upToDate(createCallerFactory(appRouter)({ user, deps: { db, env, email, model: standIn } }))
  }
  /** The link in the last email sent. */
  const linked = () => new URL(sent.at(-1)!.text.match(/https?:\/\/\S+/)![0])

  return { pool, db, env, email, callerFor, linked }
}

type Connection = ReturnType<typeof connect>

async function using<T>(work: (c: Connection) => Promise<T>): Promise<T> {
  const connection = connect()
  try {
    return await work(connection)
  } finally {
    await connection.pool.end()
  }
}

/** The six-digit code an authenticator app would show. */
export function oneTimeCode(secret: string, at = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const bits = [...secret.replace(/=+$/, '')].map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('')
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)))
  const hmac = createHmac('sha1', key).update(counter).digest()
  const offset = hmac.at(-1)! & 0xf
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

/** An empty database with the owner's account, password and second step. Returns the authenticator's secret. */
export const reset = () =>
  using(async ({ pool, db, env, email, linked }) => {
    await migrate(drizzle({ client: pool }), { migrationsFolder: 'drizzle' })
    const tables = await pool.query(`select tablename from pg_tables where schemaname = 'public'`)
    const names = tables.rows.map((row: { tablename: string }) => `"${row.tablename}"`).join(', ')
    await db.execute(sql.raw(`truncate ${names} restart identity cascade`))
    await ensureAccounts(db, { OWNER_EMAIL: OWNER.email })
    await db.update(schema.user).set({ name: OWNER.name }).where(eq(schema.user.email, OWNER.email))

    const auth = createAuth({ db, env, email })
    await auth.api.requestPasswordReset({ body: { email: OWNER.email, redirectTo: '/owner/set-password' } })
    const token = linked().pathname.split('/').at(-1)!
    await auth.api.resetPassword({ body: { token, newPassword: OWNER.password } })

    const { headers } = await auth.api.signInEmail({
      body: { email: OWNER.email, password: OWNER.password },
      returnHeaders: true,
    })
    const cookie = (from: Headers) =>
      from
        .getSetCookie()
        .map((c) => c.split(';')[0])
        .join('; ')
    const signedIn = new Headers({ cookie: cookie(headers), origin: APP_URL })
    const setup = await auth.api.enableTwoFactor({ body: { password: OWNER.password }, headers: signedIn })
    if (!('totpURI' in setup)) throw new Error('no authenticator secret')
    const secret = new URL(setup.totpURI).searchParams.get('secret')!
    await auth.api.verifyTOTP({ body: { code: oneTimeCode(secret) }, headers: signedIn })
    return secret
  })

/** Sign-ins are limited to a few a minute, and the tests sign in more often than a person. */
export const forgetSignIns = () => using(async ({ db }) => void (await db.delete(schema.rateLimit)))

export interface Seeded {
  id: string
  name: string
  clientEmail: string
  /** The path of the invitation link. It signs the client in, and nothing here has used it. */
  invitation: string
}

const tag = () => randomBytes(3).toString('hex')

async function project(c: Connection, label: string, kind: ProjectKind = 'new'): Promise<Seeded> {
  const owner = await c.callerFor(OWNER.email)
  const name = `${label} ${tag()}`
  const clientEmail = `sam-${tag()}${tag()}@example.com`
  const { id } = await owner.owner.createProject({ clientEmail, clientName: 'Sam', name, kind })
  return { id, name, clientEmail, invitation: '' }
}

async function invite(c: Connection, seeded: Seeded): Promise<Seeded> {
  const owner = await c.callerFor(OWNER.email)
  await owner.owner.invite({ id: seeded.id, fromName: OWNER.name })
  const { pathname, hash } = c.linked()
  return { ...seeded, invitation: `${pathname}${hash}` }
}

/** The client starts and answers two questions, so a third is on screen. */
async function answered(c: Connection, seeded: Seeded) {
  const client = await c.callerFor(seeded.clientEmail)
  const { id } = seeded
  await client.client.start({ id })
  for (const [question, text] of [
    [1, 'They write their name in a binder at the desk.'],
    [2, 'Tools come back late and nobody notices for weeks.'],
  ] as const) {
    await client.client.answer({ id, answer: { question, text, choice: '', skipped: false } })
  }
  return client
}

/** Interviewed to the end, with the document written and this many of its parts checked. */
async function written(c: Connection, seeded: Seeded, checked: number) {
  const client = await answered(c, seeded)
  const { id } = seeded
  await client.client.finish({ id })
  const view = await client.client.writeDocument({ id })
  if (view.stage !== 'written') throw new Error(`no document: ${view.stage}`)
  for (const { key, revision } of view.parts.slice(0, checked)) {
    await client.client.checkPart({ id, version: view.version, key, revision })
  }
}

/** Whether a stranger can try the app, which puts the link to it on the public pages. */
export const setTrials = (open: boolean) =>
  using(async (c) => {
    const owner = await c.callerFor(OWNER.email)
    await owner.owner.setTrialsOpen({ open })
  })

/** Invited, and not opened yet. */
export const newInvitation = () => using(async (c) => invite(c, await project(c, 'Tool library')))

export const DRAFT = 'I was halfway through saying that the binder goes missing on'

/** An interview under way, with words typed and not sent. */
export const withDraft = () =>
  using(async (c) => {
    const seeded = await invite(c, await project(c, 'Seed swap'))
    const client = await answered(c, seeded)
    // "Save and exit", as the client would.
    await client.client.pause({ id: seeded.id, typed: { question: 3, draft: DRAFT } })
    return seeded
  })

/** A long document the client is part way through checking. */
export const beingChecked = () =>
  using(async (c) => {
    const seeded = await invite(c, await project(c, 'Repair cafe'))
    await written(c, seeded, 4)
    return seeded
  })

/** Every part checked, so only the owner's sign-off is left. */
export const readyToSign = () =>
  using(async (c) => {
    const seeded = await invite(c, await project(c, 'Garden rota'))
    await written(c, seeded, 10)
    return seeded
  })

/** A project about changes, with the owner's word that the summary of the app is right. */
async function described(c: Connection): Promise<Seeded> {
  const seeded = await project(c, 'Lending desk', 'changes')
  const owner = await c.callerFor(OWNER.email)
  const { id } = seeded
  await owner.owner.saveAppSources({ id, repo: '', pasted: 'Volunteers lend tools and mark them returned.' })
  await owner.owner.readApp({ id })
  await owner.owner.confirmApp({ id, revision: (await owner.owner.app({ id })).revision })
  return seeded
}

/** The app is described, and nobody is invited yet. */
export const readyToInvite = () => using(described)

export const APP_FILE = 'Lending desk requirements, second draft.txt'

/** A long summary of an app, read from a file and not checked yet. */
export const longSummary = () =>
  using(async (c) => {
    const seeded = await project(c, 'Lending desk', 'changes')
    const owner = await c.callerFor(OWNER.email)
    const { id } = seeded
    const data = Buffer.from('Volunteers lend tools and mark them returned.').toString('base64')
    await owner.owner.addAppFile({ id, file: { name: APP_FILE, type: 'text/plain', data } })
    await owner.owner.readApp({ id })
    return seeded
  })

/** Changes to an app that exists, written and waiting for the client. */
export const changesToCheck = () =>
  using(async (c) => {
    const seeded = await invite(c, await described(c))
    await written(c, seeded, 0)
    return seeded
  })

/**
 * Two apps connected to the owner's account, one of them used, and nothing
 * else. Written straight to the tables: approving one needs a real agent.
 */
export const connectAgents = () =>
  using(async ({ db }) => {
    const [owner] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email))
    const userId = owner!.id
    await db.delete(schema.oauthConsent)
    const used = `claude-${tag()}`
    const unused = `claude-code-${tag()}`
    const now = new Date()
    for (const [clientId, name] of [
      [used, 'Claude'],
      [unused, 'Claude Code'],
    ] as const) {
      await db.insert(schema.oauthClient).values({ id: clientId, clientId, name, redirectUris: [] })
      await db
        .insert(schema.oauthConsent)
        .values({ id: clientId, clientId, userId, scopes: ['openid'], createdAt: now, updatedAt: now })
    }
    await db.insert(schema.agentUse).values({ userId, clientId: used })
  })
