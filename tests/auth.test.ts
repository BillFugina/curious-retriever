import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { createHmac } from 'node:crypto'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ensureAccounts } from '../server/accounts.js'
import { createAuth } from '../server/auth.js'
import { schema, type Db } from '../server/db/client.js'
import type { Email } from '../server/email/email.js'
import { parseEnv } from '../server/env.js'
import { appRouter } from '../server/router.js'
import { createCallerFactory, type Context, type SessionUser } from '../server/trpc.js'

const url = process.env.DATABASE_URL
const ORIGIN = 'http://localhost:5173'
const OWNER = 'owner@example.com'
const CLIENT = 'client@example.com'
const PASSWORD = 'a long enough passphrase'

/** RFC 6238, so the test can play the authenticator app. */
function totp(base32: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const bits = [...base32.replace(/=+$/, '')].map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('')
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)))
  const hash = createHmac('sha1', key).update(counter).digest()
  const offset = hash[hash.length - 1]! & 15
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

// Needs Postgres. CI always has it; locally, set DATABASE_URL to a throwaway database.
describe.skipIf(!url)('sign-in', () => {
  const pool = new pg.Pool({ connectionString: url })
  const db = drizzle({ client: pool, schema }) as unknown as Db
  const sent: Email[] = []
  const env = parseEnv({ DATABASE_URL: url, BETTER_AUTH_SECRET: 'x'.repeat(40), OWNER_EMAIL: OWNER })
  const auth = createAuth({ db, env, email: { send: async (e) => void sent.push(e) } })

  const post = (path: string, body: unknown, cookie = '') =>
    auth.handler(
      new Request(`${ORIGIN}/api/auth${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
        body: JSON.stringify(body),
      }),
    )
  const follow = (link: string) => auth.handler(new Request(link))
  const cookies = (r: Response) =>
    r.headers
      .getSetCookie()
      .filter((c) => !/Max-Age=0/i.test(c))
      .map((c) => c.split(';')[0])
      .join('; ')
  const sessionOf = (cookie: string) => auth.api.getSession({ headers: new Headers({ cookie }) })
  const lastLink = () => sent.at(-1)!.text.match(/https?:\/\/\S+/)![0]
  const askForLink = (email: string) =>
    post('/sign-in/magic-link', { email, callbackURL: '/', errorCallbackURL: '/link-expired' })

  beforeAll(async () => {
    await migrate(drizzle({ client: pool }), { migrationsFolder: 'drizzle' })
  })
  beforeEach(async () => {
    await db.execute(sql`truncate "user", verification, rate_limit cascade`)
    await ensureAccounts(db, { OWNER_EMAIL: OWNER, TEST_CLIENT_EMAIL: CLIENT })
    sent.length = 0
  })
  afterAll(() => pool.end())

  it('signs an invited client in by emailed link, once', async () => {
    expect((await askForLink(CLIENT)).status).toBe(200)
    const link = lastLink()
    const first = await follow(link)
    expect((await sessionOf(cookies(first)))?.user.email).toBe(CLIENT)
    const second = await follow(link)
    expect(second.headers.get('location')).toContain('/link-expired')
    expect(cookies(second)).not.toContain('session_token')
  })

  it('answers a stranger the same way and sends nothing', async () => {
    expect((await askForLink('stranger@example.com')).status).toBe(200)
    expect(sent).toHaveLength(0)
  })

  it('never sends the owner a link', async () => {
    expect((await askForLink(OWNER)).status).toBe(200)
    expect((await askForLink(OWNER.toUpperCase())).status).toBe(200)
    expect(sent).toHaveLength(0)
  })

  it('refuses a link sent before the account became the owner', async () => {
    await askForLink(CLIENT)
    const link = lastLink()
    await db.execute(sql`update "user" set role = 'owner' where email = ${CLIENT}`)
    const response = await follow(link)
    const session = await sessionOf(cookies(response))
    expect(session).toBeNull()
  })

  it('lets nobody sign themselves up, and gives a client no password', async () => {
    const signUp = await post('/sign-up/email', { email: 'new@example.com', password: PASSWORD, name: 'New' })
    expect(signUp.ok).toBe(false)
    await post('/request-password-reset', { email: CLIENT, redirectTo: '/owner/set-password' })
    expect(sent).toHaveLength(0)
  })

  it('takes the owner from no password to password plus code', async () => {
    await post('/request-password-reset', { email: OWNER, redirectTo: '/owner/set-password' })
    const token = new URL(lastLink()).pathname.split('/').at(-1)!
    expect((await post('/reset-password', { token, newPassword: PASSWORD })).status).toBe(200)

    const first = await post('/sign-in/email', { email: OWNER, password: PASSWORD })
    let cookie = cookies(first)
    const enable = await post('/two-factor/enable', { password: PASSWORD }, cookie)
    const { totpURI } = (await enable.json()) as { totpURI: string }
    const secret = new URL(totpURI).searchParams.get('secret')!
    const confirmed = await post('/two-factor/verify-totp', { code: totp(secret) }, cookie)
    expect(confirmed.status).toBe(200)

    // From now on the password alone does not make a session.
    const second = await post('/sign-in/email', { email: OWNER, password: PASSWORD })
    expect(await second.clone().json()).toMatchObject({ twoFactorRedirect: true })
    cookie = cookies(second)
    expect(await sessionOf(cookie)).toBeNull()
    const verified = await post('/two-factor/verify-totp', { code: totp(secret) }, cookie)
    expect((await sessionOf(cookies(verified)))?.user.twoFactorEnabled).toBe(true)
  })
})

describe('owner-only procedures', () => {
  // The refusals happen before anything reads the database, so none is needed here.
  const caller = (user: Partial<SessionUser> | null) =>
    createCallerFactory(appRouter)({
      deps: undefined as unknown as Context['deps'],
      user: user && {
        id: '1',
        email: OWNER,
        role: 'owner',
        twoFactorEnabled: true,
        signedInAt: new Date(),
        ...user,
      },
    })

  it('refuse everyone but a freshly signed-in owner with two-factor', async () => {
    await expect(caller(null).owner.projects()).rejects.toThrow('UNAUTHORIZED')
    await expect(caller({ role: 'client' }).owner.projects()).rejects.toThrow('FORBIDDEN')
    await expect(caller({ twoFactorEnabled: false }).owner.projects()).rejects.toThrow('two-factor')
    await expect(caller({ signedInAt: new Date(0) }).owner.projects()).rejects.toThrow('Sign in again')
  })
})
