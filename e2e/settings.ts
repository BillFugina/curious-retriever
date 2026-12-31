/**
 * Where the browser tests run. They erase every table, so the database has to
 * be named for them alone and be on this computer.
 */

function throwaway(): string {
  const url = process.env.E2E_DATABASE_URL
  if (!url) throw new Error('Set E2E_DATABASE_URL to a throwaway Postgres database. The browser tests erase it.')
  const { hostname } = new URL(url)
  if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
    throw new Error(`E2E_DATABASE_URL must be on this computer, not ${hostname}. The browser tests erase it.`)
  }
  return url
}

export const APP_PORT = 4173
export const API_PORT = 3101
export const MODEL_PORT = 4117
export const APP_URL = `http://localhost:${APP_PORT}`

export const OWNER = { email: 'owner@example.com', password: 'a password only the tests use', name: 'Jordan' }

/**
 * Everything the app reads from its environment, so nothing of a developer's
 * own reaches a test: no real database, no email and no paid model.
 */
export const serverEnv = () => ({
  DATABASE_URL: throwaway(),
  BETTER_AUTH_SECRET: 'browser-tests-only-not-a-real-secret',
  BETTER_AUTH_URL: APP_URL,
  OWNER_EMAIL: OWNER.email,
  ANTHROPIC_API_KEY: 'stand-in',
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${MODEL_PORT}`,
  API_PORT: String(API_PORT),
  RESEND_API_KEY: '',
  EMAIL_FROM: '',
  CRON_SECRET: '',
  INTERVIEW_MODEL: '',
  INTERVIEW_EFFORT: '',
  INTERVIEW_BUDGET_USD: '',
  VERCEL_ENV: '',
  VERCEL_URL: '',
  VERCEL_BRANCH_URL: '',
  VERCEL_PROJECT_PRODUCTION_URL: '',
})
