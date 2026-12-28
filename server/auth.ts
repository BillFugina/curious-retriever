import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { magicLink, twoFactor } from 'better-auth/plugins'
import { eq } from 'drizzle-orm'
import { db as defaultDb, schema, type Db } from './db/client.js'
import { emailSender, type EmailSender } from './email/email.js'
import { appOrigin, env as defaultEnv, trustedOrigins, type Env } from './env.js'
import { invitationSignIn } from './invitations.js'

export const APP_NAME = 'Curious Retriever'
export const LINK_MINUTES = 15

export interface AuthDeps {
  db: Db
  env: Env
  email: EmailSender
}

/**
 * Two kinds of sign-in. Clients get an emailed link (or their invitation). The owner uses a password and an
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
      },
    }),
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
      },
    },
    plugins: [
      twoFactor({ issuer: APP_NAME }),
      invitationSignIn(db),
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
    ],
    databaseHooks: {
      session: {
        create: {
          // Second lock: a link sent before an account became the owner's still can't sign it in.
          before: async (session, context) => {
            if (context?.path !== '/magic-link/verify' && context?.path !== '/invitation/accept') return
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
