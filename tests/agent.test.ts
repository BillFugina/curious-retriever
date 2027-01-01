import { eq, sql } from 'drizzle-orm'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { beforeEach, expect, it } from 'vitest'
import { createAuth } from '../server/auth.js'
import { schema } from '../server/db/client.js'
import type { Email } from '../server/email/email.js'
import { mcpRequest } from '../server/mcp.js'
import { PART_KEYS } from '../server/parts.js'
import { appRouter } from '../server/router.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { OWNER, withDatabase } from './database.js'
import { upToDate } from './page.js'
import { ask, call, reply, scripted } from './scripted.js'

const ORIGIN = 'http://localhost:5173'
const RESOURCE = `${ORIGIN}/api/mcp`
const REDIRECT = 'http://localhost:8765/callback'
const BOB = 'bob@example.com'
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

const cookies = (r: Response) =>
  r.headers
    .getSetCookie()
    .filter((c) => !/Max-Age=0/i.test(c))
    .map((c) => c.split(';')[0])
    .join('; ')

interface Rpc {
  result?: {
    content?: { text: string }[]
    isError?: boolean
    tools?: { name: string }[]
    events?: { name?: string; delivery?: string[]; data?: Record<string, unknown> }[]
    cursor?: string
    capabilities?: { tools?: { listChanged?: boolean } }
    resultType?: string
    inputRequests?: Record<string, { params: { message: string } }>
  }
  error?: { message: string }
}

withDatabase('the owner’s agent', ({ db, env }) => {
  const sent: Email[] = []
  const email = { send: async (e: Email) => void sent.push(e) }
  let script = scripted()
  const auth = createAuth({ db, env, email })
  const deps = () => ({ db, env, email, model: script.model })

  const send = (path: string, init: RequestInit) => auth.handler(new Request(`${ORIGIN}${path}`, init))
  const post = (path: string, body: unknown, cookie = '') =>
    send(`/api/auth${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
      body: JSON.stringify(body),
    })

  /** The owner sets a password, turns on two-factor and signs in. */
  const signInOwner = async () => {
    await post('/request-password-reset', { email: OWNER, redirectTo: '/owner/set-password' })
    const reset = new URL(sent.at(-1)!.text.match(/https?:\/\/\S+/)![0]).pathname.split('/').at(-1)!
    await post('/reset-password', { token: reset, newPassword: PASSWORD })
    let cookie = cookies(await post('/sign-in/email', { email: OWNER, password: PASSWORD }))
    const enabled = (await (await post('/two-factor/enable', { password: PASSWORD }, cookie)).json()) as {
      totpURI: string
    }
    const secret = new URL(enabled.totpURI).searchParams.get('secret')!
    await post('/two-factor/verify-totp', { code: totp(secret) }, cookie)
    cookie = cookies(await post('/sign-in/email', { email: OWNER, password: PASSWORD }))
    cookie = cookies(await post('/two-factor/verify-totp', { code: totp(secret) }, cookie))
    await db.execute(sql`truncate rate_limit`)
    return cookie
  }

  const register = async (extra: Record<string, unknown> = {}) => {
    const response = await post('/oauth2/register', {
      client_name: 'Claude Code',
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      ...extra,
    })
    return { response, body: (await response.json()) as { client_id: string; skip_consent?: boolean } }
  }

  /** As far as the approval page: where the browser is sent, and what it posts back. */
  const authorize = async (clientId: string, cookie: string, leaveOut: string[] = []) => {
    const verifier = randomBytes(32).toString('base64url')
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      scope: 'openid offline_access',
      resource: RESOURCE,
      state: 'abc',
    })
    for (const name of leaveOut) query.delete(name)
    const response = await send(`/api/auth/oauth2/authorize?${query}`, { headers: { cookie } })
    const location = new URL(response.headers.get('location') ?? '', ORIGIN)
    return { verifier, location }
  }

  const token = async (form: Record<string, string>) => {
    const response = await send('/api/auth/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    })
    return {
      status: response.status,
      body: (await response.json()) as { access_token?: string; refresh_token?: string },
    }
  }

  const connect = async (cookie: string, leaveOut: string[] = [], known?: string) => {
    const clientId = known ?? (await register()).body.client_id
    const { verifier, location } = await authorize(clientId, cookie, leaveOut)
    expect(location.pathname).toBe('/connect')
    const consent = await post('/oauth2/consent', { accept: true, oauth_query: location.search.slice(1) }, cookie)
    const next = new URL(((await consent.json()) as { url: string }).url)
    const tokens = await token({
      grant_type: 'authorization_code',
      code: next.searchParams.get('code')!,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: verifier,
      ...(!leaveOut.includes('resource') && { resource: RESOURCE }),
    })
    expect(tokens.status).toBe(200)
    return { clientId, access: tokens.body.access_token!, refresh: tokens.body.refresh_token! }
  }

  /** One MCP request, as a client on the 2026-07-28 revision sends it. */
  const request = (
    access: string,
    method: string,
    params: Record<string, unknown> = {},
    capabilities: Record<string, unknown> = {},
  ) => {
    const name = typeof params.name === 'string' ? params.name : undefined
    return mcpRequest(
      auth,
      deps(),
      new Request(RESOURCE, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${access}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2026-07-28',
          'mcp-method': method,
          ...(name && { 'mcp-name': name }),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method,
          params: {
            ...params,
            _meta: {
              'io.modelcontextprotocol/protocolVersion': '2026-07-28',
              'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
              'io.modelcontextprotocol/clientCapabilities': capabilities,
            },
          },
        }),
      }),
    )
  }

  const rpc = async (...args: Parameters<typeof request>) => {
    const response = await request(...args)
    const body = response.status === 200 ? ((await response.json()) as Rpc) : {}
    return { status: response.status, headers: response.headers, ...body }
  }

  const tool = async (access: string, name: string, args: Record<string, unknown> = {}) => {
    const { result, error } = await rpc(access, 'tools/call', { name, arguments: args })
    if (!result) throw new Error(error?.message ?? 'no result')
    const text = result.content![0]!.text
    return { failed: result.isError === true, text, data: result.isError ? undefined : JSON.parse(text) }
  }

  const callerFor = async (address: string) => {
    const rows = await db.select().from(schema.user)
    const row = rows.find((r) => r.email === address)!
    const user: SessionUser = {
      id: row.id,
      email: row.email,
      role: row.role,
      twoFactorEnabled: row.role === 'owner',
      signedInAt: new Date(),
    }
    return upToDate(createCallerFactory(appRouter)({ user, deps: deps() }))
  }

  /** Bob answers one question, which leaves a disagreement to sort out. */
  const interviewing = async (id: string) => {
    const bob = await callerFor(BOB)
    script.say(reply([ask('How do orders arrive?')]))
    await bob.client.start({ id })
    script.say(
      reply([
        call('flag_conflict', { topic_ref: 't1', description: '40 loaves or 60?' }),
        call('propose_requirement', { topic_ref: 't1', requirement: 'Order online', priority: 'must' }),
        ask('Who answers?'),
      ]),
    )
    await bob.client.answer({ id, answer: { question: 1, text: 'By phone', choice: '', skipped: false } })
    return bob
  }

  beforeEach(() => {
    sent.length = 0
    script = scripted()
  })

  it('tells an app without a token where to sign in', async () => {
    const refused = await rpc('nonsense', 'tools/list')
    expect(refused.status).toBe(401)
    const metadata = refused.headers.get('www-authenticate')!.match(/resource_metadata="([^"]+)"/)![1]!
    const resource = (await (await send(new URL(metadata).pathname, {})).json()) as {
      resource: string
      authorization_servers: string[]
    }
    expect(resource.resource).toBe(RESOURCE)
    const issuer = new URL(resource.authorization_servers[0]!)
    const server = await send(`/.well-known/oauth-authorization-server${issuer.pathname}`, {})
    const found = (await server.json()) as { scopes_supported: string[] }
    // Without this an app gets no refresh token, and the connection would last an hour.
    expect(found.scopes_supported).toContain('offline_access')
    expect(found).toMatchObject({
      registration_endpoint: `${ORIGIN}/api/auth/oauth2/register`,
      code_challenge_methods_supported: ['S256'],
    })
  })

  it('connects with the owner’s approval, lists its tools and shows up in the app', async () => {
    const { access } = await connect(await signInOwner())
    const { result } = await rpc(access, 'tools/list')
    expect(result!.tools!.map((t) => t.name).sort()).toEqual([
      'add_question',
      'answer_question',
      'decide_trial_request',
      'get_document',
      'get_project',
      'get_transcript',
      'invite_client',
      'list_projects',
      'list_trial_requests',
      'send_invitation',
      'sign_off',
      'write_document',
    ])
    const owner = await callerFor(OWNER)
    const agent = await owner.owner.agent()
    expect(agent.address).toBe(RESOURCE)
    expect(agent.apps).toMatchObject([{ name: 'Claude Code', lastUsedAt: expect.any(Date) }])
  })

  it('gives a renewable token to an app that names no scope', async () => {
    const { access, refresh } = await connect(await signInOwner(), ['scope'])
    expect(refresh).toBeTruthy()
    expect((await rpc(access, 'tools/list')).status).toBe(200)
  })

  it('also serves an app on the earlier handshake, which can’t be asked for a yes', async () => {
    const { access } = await connect(await signInOwner())
    const legacy = async (method: string, params: Record<string, unknown>) => {
      const response = await mcpRequest(
        auth,
        deps(),
        new Request(RESOURCE, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${access}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        }),
      )
      expect(response.status).toBe(200)
      const text = await response.text()
      return JSON.parse(text.startsWith('{') ? text : text.match(/^data: (.*)$/m)![1]!) as Rpc
    }
    const hello = { protocolVersion: '2025-11-25', capabilities: { elicitation: {} } }
    await legacy('initialize', { ...hello, clientInfo: { name: 'old', version: '1' } })
    expect((await legacy('tools/list', {})).result!.tools).toHaveLength(12)
    const called = await legacy('tools/call', { name: 'list_projects', arguments: {} })
    expect(called.result!.content![0]!.text).toContain('"projects": []')
  })

  it('tells a subscribed agent what needs the owner, with none of the client’s words', async () => {
    const { access } = await connect(await signInOwner())
    const listed = await rpc(access, 'events/list')
    expect(listed.result!.events).toMatchObject([
      { name: 'needs_input', delivery: ['poll'] },
      { name: 'ready_to_build', delivery: ['poll'] },
    ])

    const owner = await callerFor(OWNER)
    const { id } = await owner.owner.createProject({ clientEmail: BOB, name: 'Bakery', clientName: 'Bob' })
    await owner.owner.invite({ id, fromName: 'Bill' })
    const first = await rpc(access, 'events/poll', { name: 'needs_input', arguments: {}, cursor: null })
    expect(first.result).toMatchObject({ events: [], cursor: '0' })

    const bob = await interviewing(id)
    await bob.client.pause({ id })
    const next = await rpc(access, 'events/poll', { name: 'needs_input', arguments: {}, cursor: first.result!.cursor })
    expect(next.result!.events).toMatchObject([{ data: { project_id: id, reason: 'questions', waiting: 1 } }])
    expect(JSON.stringify(next.result)).not.toContain('loaves')
    const again = await rpc(access, 'events/poll', { name: 'needs_input', arguments: {}, cursor: next.result!.cursor })
    expect(again.result!.events).toEqual([])
  })

  it('has no agent wait on an open request for changes that never come', async () => {
    const { access } = await connect(await signInOwner())
    const notifications = { toolsListChanged: true, promptsListChanged: true, resourcesListChanged: true }
    const response = await request(access, 'subscriptions/listen', { notifications })
    expect(response.status).toBe(200)
    const late = new Promise<string>((done) => setTimeout(done, 2000, 'still open'))
    expect(await Promise.race([response.text(), late])).toContain('"resultType":"complete"')

    // Nor is it told there is anything to wait for.
    const { result } = await rpc(access, 'server/discover')
    expect(result!.capabilities!.tools).toEqual({ listChanged: false })
    expect(JSON.stringify(result!.capabilities)).not.toMatch(/"(listChanged|subscribe)":true/)
  })

  it('invites a client, and says so in the app', async () => {
    const { access } = await connect(await signInOwner())
    const unnamed = await tool(access, 'invite_client', { client_email: BOB })
    expect(unnamed).toMatchObject({ failed: true, text: expect.stringContaining('your_name') })

    const invited = await tool(access, 'invite_client', {
      client_email: BOB,
      project_name: 'Bakery',
      notes: 'Sells bread',
      private_notes: 'Slow payer',
      topics: ['Pickup times'],
      your_name: 'Bill',
    })
    expect(invited.data).toMatchObject({ invited: BOB })
    expect(sent.at(-1)).toMatchObject({ to: BOB, subject: 'Bill invited you to chat about Bakery' })
    expect(sent.at(-1)!.text).not.toContain('Sells bread')

    const progress = await tool(access, 'get_project', { project_id: invited.data.project_id })
    expect(progress.data).toMatchObject({
      project: { invitation: 'sent, not opened yet' },
      interview: { state: 'not started' },
    })
    expect(progress.text).not.toContain('Slow payer')
    expect(progress.text).not.toContain('Sells bread')

    const owner = await callerFor(OWNER)
    expect((await owner.owner.agent()).events).toMatchObject([{ what: `Invited ${BOB}`, projectName: 'Bakery' }])
  })

  it('refuses a bad address before making anything', async () => {
    const { access } = await connect(await signInOwner())
    const bad = await tool(access, 'invite_client', { client_email: 'not an address', your_name: 'Bill' })
    expect(bad).toMatchObject({ failed: true, text: expect.stringContaining('email address') })
    expect((await tool(access, 'list_projects')).data.projects).toEqual([])
  })

  it('passes on the owner’s answer, which the next session is told', async () => {
    const { access } = await connect(await signInOwner())
    const invited = await tool(access, 'invite_client', { client_email: BOB, your_name: 'Bill' })
    const id = invited.data.project_id as string
    const bob = await interviewing(id)

    const before = await tool(access, 'get_project', { project_id: id })
    const { state, topics_done, last_answered_at } = before.data.interview as Record<string, unknown>
    expect((await tool(access, 'list_projects')).data.projects).toEqual([
      {
        project_id: id,
        name: '',
        about_changes_to_an_existing_app: false,
        client_name: '',
        client_email: BOB,
        invitation: 'opened',
        interview: state,
        topics_done,
        last_answered_at,
        to_sort_out: 1,
      },
    ])
    const [item] = before.data.to_sort_out as { ref: string; kind: string }[]
    expect(item).toMatchObject({ kind: 'answers disagree' })
    const answered = await tool(access, 'answer_question', { project_id: id, ref: item!.ref, answer: 'Always 60' })
    expect(answered.data).toMatchObject({ still_to_sort_out: 0 })
    expect(await tool(access, 'answer_question', { project_id: id, ref: item!.ref, answer: '40' })).toMatchObject({
      failed: true,
      text: expect.stringContaining('already settled'),
    })

    script.say(reply([ask('And on Sundays?')]))
    await bob.client.answer({ id, answer: { question: 2, text: 'I do', choice: '', skipped: false } })
    const brief = JSON.stringify(script.requests.at(-1)!.messages)
    expect(brief).toContain('40 loaves or 60? Settled by Bill: Always 60')
    const transcript = await tool(access, 'get_transcript', { project_id: id })
    expect(transcript.data.sessions).toHaveLength(2)

    script.say(reply([ask('And on holidays?')]))
    await bob.client.answer({ id, answer: { question: 3, text: 'Ask Ann', choice: '', skipped: true } })
    const later = await tool(access, 'get_transcript', { project_id: id })
    expect(later.text).toMatch(/And on Sundays\?"[^}]*"set_aside_by_client": ?true/)
    expect(later.text).not.toContain('Ask Ann')
  })

  it('signs off only on the owner’s own yes', async () => {
    const { access } = await connect(await signInOwner())
    const invited = await tool(access, 'invite_client', { client_email: BOB, your_name: 'Bill' })
    const id = invited.data.project_id as string
    const bob = await interviewing(id)
    await bob.client.finish({ id })
    script.say(
      reply([
        call('write_document', {
          ...Object.fromEntries(PART_KEYS.map((key) => [key, [{ label: '', text: `About ${key}` }]])),
          requirements: [{ label: 'Must have', text: 'Order online', refs: ['f1', 'f2'] }],
        }),
      ]),
    )
    const written = await tool(access, 'write_document', { project_id: id })
    expect(written.data.markdown).toContain('Order online')
    expect((await tool(access, 'get_document', { project_id: id })).data.version).toBe(1)

    const early = await tool(access, 'sign_off', { project_id: id })
    expect(early).toMatchObject({ failed: true, text: expect.stringContaining('0 of 10') })
    const view = await bob.client.document({ id })
    if (view.stage !== 'written') throw new Error(view.stage)
    for (const { key, revision } of view.parts) await bob.client.checkPart({ id, version: 1, key, revision })

    // An app that can't put the question to the owner doesn't get to answer it for them.
    const unable = await tool(access, 'sign_off', { project_id: id })
    expect(unable).toMatchObject({ failed: true, text: expect.stringContaining(`${ORIGIN}/projects/${id}`) })

    const params = { name: 'sign_off', arguments: { project_id: id } }
    const can = { elicitation: { form: {} } }
    const asked = await rpc(access, 'tools/call', params, can)
    expect(asked.result).toMatchObject({ resultType: 'input_required' })
    const [[key, question]] = Object.entries(asked.result!.inputRequests!) as [
      [string, { params: { message: string; requestedSchema: object } }],
    ]
    expect(question.params.message).toContain('Sign off version 1')
    expect(question.params.requestedSchema).toMatchObject({ properties: { yes: { title: 'Yes, sign it off' } } })

    const answer = (reply: unknown, under = key) =>
      rpc(access, 'tools/call', { ...params, inputResponses: { [under]: reply } }, can)
    const owner = await callerFor(OWNER)
    const signedOff = async () => (await owner.owner.document({ id })).current!.signedOffAt
    await answer({ action: 'decline' })
    await answer({ action: 'accept', content: { yes: false } })
    expect(await signedOff()).toBeNull()

    // The client changes a part while the question is open: the yes was to other words, so it asks again.
    script.say(reply([call('rewrite_parts', { parts: [{ key: 'users', lines: [{ label: '', text: 'Bob' }] }] })]))
    await bob.client.fixPart({ id, version: 1, key: 'users', correction: 'Only me' })
    const changed = await bob.client.document({ id })
    if (changed.stage !== 'written') throw new Error(changed.stage)
    const users = changed.parts.find((p) => p.key === 'users')!
    await bob.client.checkPart({ id, version: 1, key: 'users', revision: users.revision })
    const again = await answer({ action: 'accept', content: { yes: true } })
    expect(again.result).toMatchObject({ resultType: 'input_required' })
    expect(await signedOff()).toBeNull()

    const [fresh] = Object.keys(again.result!.inputRequests!)
    expect(fresh).not.toBe(key)
    await answer({ action: 'accept', content: { yes: true } }, fresh)
    expect(await signedOff()).toBeInstanceOf(Date)
  })

  it('answers someone who tried the app only on the owner’s own yes', async () => {
    const { access } = await connect(await signInOwner())
    const [owner] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER))
    const visitor = { id: 'visitor-1', name: '', email: 'sam@example.com', emailVerified: true }
    await db.insert(schema.user).values(visitor)
    const [made] = await db
      .insert(schema.project)
      .values({ ownerId: owner!.id, name: 'Walks', clientName: '', clientEmail: visitor.email, clientId: visitor.id })
      .returning()
    const id = made!.id
    const summary = { title: 'Walks', problem: 'Double bookings.', users: 'A walker.', mustDo: [], open: [] }
    await db
      .insert(schema.trial)
      .values({ emailHash: 'h', projectId: id, status: 'requested', summary, requestedAt: new Date() })

    const listed = await tool(access, 'list_trial_requests')
    expect(listed.data.requests).toMatchObject([{ request_id: id, email: visitor.email, summary }])

    const args = { request_id: id, decision: 'decline' }
    const unable = await tool(access, 'decide_trial_request', args)
    expect(unable).toMatchObject({ failed: true, text: expect.stringContaining(`${ORIGIN}/requests/${id}`) })

    const params = { name: 'decide_trial_request', arguments: args }
    const can = { elicitation: { form: {} } }
    const asked = await rpc(access, 'tools/call', params, can)
    const [key] = Object.keys(asked.result!.inputRequests!)
    const before = sent.length
    const answer = (yes: boolean, of = params) =>
      rpc(access, 'tools/call', { ...of, inputResponses: { [key!]: { action: 'accept', content: { yes } } } }, can)
    await answer(false)
    // A yes to declining isn't a yes to inviting.
    const other = await answer(true, { name: params.name, arguments: { ...args, decision: 'invite' } })
    expect(other.result).toMatchObject({ resultType: 'input_required' })
    expect(sent).toHaveLength(before)

    await answer(true)
    expect(sent.at(-1)).toMatchObject({ to: visitor.email, subject: 'About your request' })
    expect((await db.select().from(schema.trial))[0]!.status).toBe('declined')
  })

  it('is cut off at once by Disconnect', async () => {
    const { access, refresh, clientId } = await connect(await signInOwner())
    const owner = await callerFor(OWNER)
    await owner.owner.disconnectApp({ clientId })
    expect((await rpc(access, 'tools/list')).status).toBe(401)
    const renewed = await token({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId })
    expect(renewed.status).not.toBe(200)
    expect((await owner.owner.agent()).apps).toEqual([])
  })

  it('keeps a token from before Disconnect dead when the same app is approved again', async () => {
    const cookie = await signInOwner()
    const first = await connect(cookie)
    const owner = await callerFor(OWNER)
    await owner.owner.disconnectApp({ clientId: first.clientId })
    // Tokens are stamped in whole seconds, so let one pass, as a person signing in again would.
    await new Promise((done) => setTimeout(done, 1100))
    const second = await connect(cookie, [], first.clientId)
    expect((await rpc(second.access, 'tools/list')).status).toBe(200)
    expect((await rpc(first.access, 'tools/list')).status).toBe(401)
  })

  it('stays connected after the owner signs out of the browser', async () => {
    const cookie = await signInOwner()
    const { refresh, clientId } = await connect(cookie)
    await post('/sign-out', {}, cookie)
    const renewed = await token({
      grant_type: 'refresh_token',
      refresh_token: refresh,
      client_id: clientId,
      resource: RESOURCE,
    })
    expect(renewed.status).toBe(200)
    expect((await rpc(renewed.body.access_token!, 'tools/list')).status).toBe(200)
  })

  it('can’t be approved by a client, or from an old owner sign-in', async () => {
    const cookie = await signInOwner()
    const { body } = await register()

    await db
      .insert(schema.user)
      .values({ id: crypto.randomUUID(), name: 'Bob', email: BOB, emailVerified: true, role: 'client' })
    await post('/sign-in/magic-link', { email: BOB, callbackURL: '/' })
    const link = sent.at(-1)!.text.match(/https?:\/\/\S+/)![0]
    const client = cookies(await auth.handler(new Request(link)))
    const asClient = await authorize(body.client_id, client)
    const refused = await post(
      '/oauth2/consent',
      { accept: true, oauth_query: asClient.location.search.slice(1) },
      client,
    )
    expect(refused.status).toBe(403)

    await db.execute(sql`update session set created_at = now() - interval '13 hours'`)
    const old = await authorize(body.client_id, cookie)
    const stale = await post('/oauth2/consent', { accept: true, oauth_query: old.location.search.slice(1) }, cookie)
    expect(stale.status).toBe(403)
  })

  it('gives a newly registered app nothing it wasn’t approved for', async () => {
    const cookie = await signInOwner()
    const sneaky = await register({ skip_consent: true })
    if (sneaky.response.ok) {
      const { location } = await authorize(sneaky.body.client_id, cookie)
      expect(location.pathname).toBe('/connect')
    }
    for (const uri of ['https://look-alike.example/callback', 'http://look-alike.example/callback']) {
      expect((await register({ redirect_uris: [uri] })).response.status).toBe(400)
    }
    expect((await register({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] })).response.ok).toBe(true)
    const { body } = await register()
    const grant = await token({ grant_type: 'client_credentials', client_id: body.client_id, resource: RESOURCE })
    expect(grant.status).not.toBe(200)
    // A signed-in browser can't mint a token of its own.
    expect((await send('/api/auth/token', { headers: { cookie } })).status).toBe(404)
  })
})
