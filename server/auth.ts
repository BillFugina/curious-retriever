import { mcp } from '@better-auth/mcp'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api'
import { jwt, magicLink, twoFactor } from 'better-auth/plugins'
import { eq } from 'drizzle-orm'
import { db as defaultDb, schema, type Db } from './db/client.js'
import { emailSender, type EmailSender } from './email/email.js'
import { appOrigin, env as defaultEnv, mcpResource, trustedOrigins, type Env } from './env.js'
import { invitationSignIn } from './invitations.js'
import { trialSignIn } from './trial-accept.js'
import { OWNER_SESSION_MS } from './trpc.js'

export const APP_NAME = 'Curious Retriever'
export const LINK_MINUTES = 15
/** Where an approval may be sent besides the owner's own computer. */
const CLAUDE_CALLBACKS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback']

/** An app on this computer, such as Claude Code, or Claude itself. */
export function mayConnect(redirect: unknown): boolean {
  if (typeof redirect !== 'string' || !URL.canParse(redirect)) return false
  const { protocol, hostname } = new URL(redirect)
  if (protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname)) return true
  return CLAUDE_CALLBACKS.includes(redirect)
}
/** An app that hasn't called for this long has to be approved again. */
export const AGENT_DAYS = 30

export interface AuthDeps {
  db: Db
  env: Env
  email: EmailSender
}

/**
 * Two kinds of sign-in. Clients and people trying the app get an emailed link (or their invitation). The owner uses a password and an
 * authenticator code, and is never given a link: Better Auth does not ask for
 * the second factor on emailed-link sign-in, so a link would skip it.
 */
export function createAuth({ db, env, email }: AuthDeps) {
  const origin = appOrigin(env)
  const isOwner = (u: { email: string; role?: string | null }) =>
    u.role === 'owner' || u.email.toLowerCase() === env.OWNER_EMAIL

  const findByEmail = async (address: string) => {
    const [row] = await db.select().from(schema.user).where(eq(schema.user.email, address.toLowerCase()))
    return row
  }

  return betterAuth({
    appName: APP_NAME,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: origin,
    basePath: '/api/auth',
    trustedOrigins: trustedOrigins(env),
    // Better Auth turns this check off under a test runner. Keep it on, so tests run what production runs.
    advanced: { disableOriginCheck: false },
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
        twoFactor: schema.twoFactor,
        rateLimit: schema.rateLimit,
        jwks: schema.jwks,
        oauthClient: schema.oauthClient,
        oauthResource: schema.oauthResource,
        oauthClientResource: schema.oauthClientResource,
        oauthRefreshToken: schema.oauthRefreshToken,
        oauthAccessToken: schema.oauthAccessToken,
        oauthConsent: schema.oauthConsent,
        oauthClientAssertion: schema.oauthClientAssertion,
      },
    }),
    // Connected apps are listed and disconnected through the app's own API, which also revokes their tokens.
    // `/token` would hand a signed-in browser a token of its own, which nothing here needs.
    disabledPaths: [
      '/token',
      '/oauth2/get-consents',
      '/oauth2/get-consent',
      '/oauth2/update-consent',
      '/oauth2/delete-consent',
    ],
    user: {
      additionalFields: { role: { type: 'string', input: false, defaultValue: 'visitor' } },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      resetPasswordTokenExpiresIn: LINK_MINUTES * 60,
      revokeSessionsOnPasswordReset: true,
      // This is how the owner sets a first password. Nobody else gets one.
      sendResetPassword: async ({ user, url }) => {
        if (!isOwner(user as { email: string; role?: string })) return
        await email.send({
          to: user.email,
          subject: `Set your ${APP_NAME} password`,
          text: `Set your password here. The link works once and lasts ${LINK_MINUTES} minutes.\n\n${url}`,
        })
      },
    },
    session: { expiresIn: 60 * 60 * 24 * 14, updateAge: 60 * 60 * 24 },
    rateLimit: {
      enabled: true,
      storage: 'database',
      customRules: {
        '/sign-in/email': { window: 60, max: 5 },
        '/sign-in/magic-link': { window: 60, max: 3 },
        '/request-password-reset': { window: 60, max: 3 },
        '/two-factor/*': { window: 60, max: 5 },
        '/invitation/accept': { window: 60, max: 5 },
        '/trial/accept': { window: 60, max: 5 },
        // Open registration is how Claude Code introduces itself. Keep it from being a firehose.
        '/oauth2/register': { window: 60, max: 10 },
      },
    },
    plugins: [
      twoFactor({ issuer: APP_NAME }),
      invitationSignIn(db),
      trialSignIn(db, env),
      magicLink({
        expiresIn: LINK_MINUTES * 60,
        disableSignUp: true,
        storeToken: 'hashed',
        // Silent for strangers and for the owner, so the page answers the same for every address.
        sendMagicLink: async ({ email: address, url }) => {
          const found = await findByEmail(address)
          if (!found || isOwner(found)) return
          await email.send({
            to: found.email,
            subject: `Your ${APP_NAME} sign-in link`,
            text: `Sign in here. The link works once and lasts ${LINK_MINUTES} minutes.\n\n${url}`,
          })
        },
      }),
      // Signs the agent's access tokens.
      jwt({ disableSettingJwtHeader: true }),
      // The sign-in for the owner's agent: an OAuth 2.1 server for /api/mcp. The
      // agent registers itself, then sends the owner here to sign in and approve.
      mcp({
        resource: mcpResource(env),
        loginPage: '/owner',
        consentPage: '/connect',
        scopes: ['openid', 'profile', 'email', 'offline_access'],
        grantTypes: ['authorization_code', 'refresh_token'],
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // A command-line app listens on localhost, whether or not it says it is one.
        clientRegistrationDefaultApplicationType: 'infer',
        // Lets the approval page say which app is asking.
        allowPublicClientPrelogin: true,
        clientRegistrationRequirePKCE: true,
        accessTokenExpiresIn: 60 * 60,
        refreshTokenExpiresIn: 60 * 60 * 24 * AGENT_DAYS,
        storeTokens: 'hashed',
        storeClientSecret: 'hashed',
        // Apps register themselves through /oauth2/register only.
        clientPrivileges: () => false,
      }),
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Anyone can register an app, under any name. So approvals only ever go back to the owner's own computer or
        // to Claude, and a look-alike can't have one sent to its own server.
        if (ctx.path === '/oauth2/register') {
          const uris = (ctx.body as { redirect_uris?: unknown } | undefined)?.redirect_uris
          if (!Array.isArray(uris) || !uris.every(mayConnect)) {
            throw new APIError('BAD_REQUEST', {
              error: 'invalid_redirect_uri',
              error_description: 'Only an app on your own computer, or Claude, can connect here.',
            })
          }
        }
        // Only the owner, with two-factor and a fresh sign-in, can connect an app.
        // The approval page says so too, but this is the check that counts.
        if (ctx.path !== '/oauth2/consent') return
        if ((ctx.body as { accept?: unknown } | undefined)?.accept !== true) return
        const session = await getSessionFromCtx(ctx)
        if (!session) return // the endpoint itself answers 401
        const user = session.user as { email: string; role?: string; twoFactorEnabled?: boolean | null }
        if (user.role !== 'owner' || user.twoFactorEnabled !== true) {
          throw new APIError('FORBIDDEN', { message: 'Only the owner can connect an app.' })
        }
        if (Date.now() - new Date(session.session.createdAt).getTime() > OWNER_SESSION_MS) {
          throw new APIError('FORBIDDEN', { message: 'Sign in again, then connect.' })
        }
      }),
    },
    databaseHooks: {
      session: {
        create: {
          // Second lock: a link sent before an account became the owner's still can't sign it in.
          before: async (session, context) => {
            const byLink = ['/magic-link/verify', '/invitation/accept', '/trial/accept']
            if (!context?.path || !byLink.includes(context.path)) return
            const [row] = await db.select().from(schema.user).where(eq(schema.user.id, session.userId))
            if (row && isOwner(row)) return false
          },
        },
      },
    },
  })
}

export type Auth = ReturnType<typeof createAuth>

let cached: Auth | undefined

export function auth(): Auth {
  if (!cached) {
    const env = defaultEnv()
    cached = createAuth({ db: defaultDb(), env, email: emailSender(env) })
  }
  return cached
}
