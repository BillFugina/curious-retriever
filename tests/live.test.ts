import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { respond, standIn } from '../e2e/stand-in.js'
import type { Model } from '../server/agent/model.js'
import { createAuth } from '../server/auth.js'
import { schema } from '../server/db/client.js'
import type { Email } from '../server/email/email.js'
import { ablyLiveUpdates, afterResponse, projectChannel, SERVER_CLIENT_ID, type LiveUpdates } from '../server/live.js'
import { appRouter } from '../server/router.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { OWNER, withDatabase } from './database.js'
import { upToDate } from './page.js'

const KEY = 'appId.keyId:not-a-real-secret'
const PROJECT = '0b8f2a4e-6c1d-4e5f-9a7b-3c2d1e0f9a8b'

function fakeFetch(respond: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = []
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return respond()
  }) as unknown as typeof fetch
  return { impl, calls }
}

describe('Ably', () => {
  it('publishes a bare "changed" to the project’s channel', async () => {
    const { impl, calls } = fakeFetch(() => new Response('{}', { status: 201 }))
    await ablyLiveUpdates(KEY, undefined, impl).publishChange(PROJECT)
    const [call] = calls
    expect(call!.url).toBe(`https://main.realtime.ably.net/channels/project%3A${PROJECT}/messages`)
    const headers = call!.init.headers as Record<string, string>
    expect(headers.Authorization).toBe(`Basic ${Buffer.from(KEY).toString('base64')}`)
    expect(Buffer.from(headers['X-Ably-ClientId']!, 'base64').toString()).toBe(SERVER_CLIENT_ID)
    // Nothing about the project goes through Ably.
    expect(JSON.parse(String(call!.init.body))).toEqual({ name: 'changed', clientId: SERVER_CLIENT_ID })
  })

  it('never throws when publishing fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const down = fakeFetch(() => Promise.reject(new Error('network down')))
    await expect(ablyLiveUpdates(KEY, undefined, down.impl).publishChange(PROJECT)).resolves.toBeUndefined()
    const refused = fakeFetch(() => new Response('nope', { status: 401 }))
    await expect(ablyLiveUpdates(KEY, undefined, refused.impl).publishChange(PROJECT)).resolves.toBeUndefined()
    expect(error).toHaveBeenCalledTimes(2)
    error.mockRestore()
  })

  it('asks for a token that can only listen to that one project', async () => {
    const { impl, calls } = fakeFetch(() => Response.json({ token: 'tok', expires: 1_900_000_000_000 }))
    const token = await ablyLiveUpdates(KEY, undefined, impl).subscribeToken(PROJECT, 'owner-1')
    expect(token).toMatchObject({ channel: projectChannel(PROJECT), token: 'tok', expires: 1_900_000_000_000 })
    const body = JSON.parse(String(calls[0]!.init.body))
    expect(body.clientId).toBe('owner-1')
    expect(JSON.parse(body.capability)).toEqual({ [`project:${PROJECT}`]: ['subscribe'] })
    // The secret half of the key never goes in a request body.
    expect(String(calls[0]!.init.body)).not.toContain('not-a-real-secret')
  })

  it('rejects a key without a secret', () => {
    expect(() => ablyLiveUpdates('appId.keyId')).toThrow()
  })

  it('hands a publish to Vercel, so the response doesn’t wait for it', async () => {
    const key = Symbol.for('@vercel/request-context')
    const globals = globalThis as Record<symbol, unknown>
    const handed: Promise<unknown>[] = []
    globals[key] = { get: () => ({ waitUntil: (p: Promise<unknown>) => handed.push(p) }) }
    try {
      const never = new Promise<void>(() => {})
      await afterResponse(never)
      expect(handed).toEqual([never])
    } finally {
      delete globals[key]
    }
  })
})

withDatabase('telling an open page', ({ db, env }) => {
  const sent: Email[] = []
  const email = { send: async (message: Email) => void sent.push(message) }
  const auth = createAuth({ db, env, email })
  const published: string[] = []
  const live: LiveUpdates = {
    publishChange: async (id) => void published.push(id),
    subscribeToken: async (id) => ({ url: 'test', channel: projectChannel(id), token: 't', expires: 0 }),
  }

  const callerFor = async (address: string, updates: LiveUpdates | null = live, model: Model = standIn) => {
    const [row] = await db.select().from(schema.user).where(eq(schema.user.email, address))
    const user: SessionUser = {
      id: row!.id,
      email: row!.email,
      role: row!.role,
      twoFactorEnabled: row!.role === 'owner',
      signedInAt: new Date(),
    }
    const deps = { db, env, email, model, live: updates ?? undefined }
    return upToDate(createCallerFactory(appRouter)({ user, deps }))
  }

  /** A project with its client invited and signed in. */
  const invited = async (clientEmail: string) => {
    const owner = await callerFor(OWNER)
    const { id } = await owner.owner.createProject({ clientEmail, clientName: 'Sam', name: 'Tools' })
    await owner.owner.invite({ id, fromName: 'Jordan' })
    const token = sent.at(-1)!.text.match(/\/invite#(\S+)/)![1]!
    await auth.handler(
      new Request('http://localhost:5173/api/auth/invitation/accept', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
        body: JSON.stringify({ token }),
      }),
    )
    return id
  }

  beforeEach(() => {
    published.length = 0
  })

  it('tells it of the first open and each change, and not of reads or words not sent', async () => {
    const id = await invited('sam@example.com')
    // Creating one has nobody to tell. Inviting does.
    expect(published).toEqual([id])
    const client = await callerFor('sam@example.com')

    await client.client.interview({ id })
    expect(published).toHaveLength(2)
    await client.client.interview({ id })
    expect(published).toHaveLength(2)

    await client.client.start({ id })
    expect(published).toHaveLength(3)
    const page = await client.page(id)
    await page.keep(1, 'Half a sentence')
    await (await callerFor(OWNER)).owner.interview({ id })
    expect(published).toHaveLength(3)

    await page.answer(1)
    expect(published).toEqual([id, id, id, id])
  })

  it('tells it when a change is refused after the client’s words were kept', async () => {
    const id = await invited('sam@example.com')
    // A writer that finds nothing to change, so the correction is refused and stays waiting.
    const changesNothing: Model = {
      ...standIn,
      respond: async (request) => {
        const response = respond(request)
        for (const block of response.content) {
          if (block.type === 'tool_use' && block.name === 'rewrite_parts') block.input = { parts: [] }
        }
        return response
      },
    }
    const client = await callerFor('sam@example.com', live, changesNothing)
    await client.client.start({ id })
    for (const question of [1, 2]) {
      await client.client.answer({ id, answer: { question, text: 'By hand.', choice: '', skipped: false } })
    }
    await client.client.finish({ id })
    const view = await client.client.writeDocument({ id })
    if (view.stage !== 'written') throw new Error(`no document: ${view.stage}`)
    published.length = 0

    const correction = { id, version: view.version, key: view.parts[0]!.key, correction: 'Not quite.', seen: '' }
    await expect(client.client.fixPart(correction)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect(published).toEqual([id])
  })

  it('says nothing when a change is refused to a stranger', async () => {
    const theirs = await invited('sam@example.com')
    await invited('ann@example.com')
    published.length = 0
    const other = await callerFor('ann@example.com')
    await expect(other.client.start({ id: theirs })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(published).toEqual([])
  })

  it('gives a token to the owner of the project alone, and none when live updates are off', async () => {
    const id = await invited('sam@example.com')
    const owner = await callerFor(OWNER)
    await expect(owner.owner.liveToken({ id })).resolves.toMatchObject({ channel: `project:${id}` })
    await expect(owner.owner.liveToken({ id: PROJECT })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect((await callerFor('sam@example.com')).owner.liveToken({ id })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    const off = await callerFor(OWNER, null)
    await expect(off.owner.liveToken({ id })).resolves.toBeNull()
  })
})
