/**
 * Where the browser tests run. They erase every table, so the database has to
 * be on this computer and named as one that can be thrown away.
 */

function throwaway(): string {
  const url = process.env.E2E_DATABASE_URL
  if (!url) throw new Error('Set E2E_DATABASE_URL to a throwaway Postgres database. The browser tests erase it.')
  const { protocol, hostname, pathname, searchParams } = new URL(url)
  // The driver reads other kinds of address differently from this.
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
    throw new Error('E2E_DATABASE_URL must start with postgres://. The browser tests erase it.')
  }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
    throw new Error(`E2E_DATABASE_URL must be on this computer, not ${hostname}. The browser tests erase it.`)
  }
  // The driver takes these over the address above.
  if (searchParams.has('host') || searchParams.has('hostaddr')) {
    throw new Error('E2E_DATABASE_URL can’t name its host in a parameter. The browser tests erase it.')
  }
  // A developer's own database is on this computer too.
  if (!/browser|e2e/.test(pathname)) {
    throw new Error('Name the database in E2E_DATABASE_URL with "browser" or "e2e". The browser tests erase it.')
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
  TRIAL_BUDGET_USD: '',
  TRIAL_MONTHLY_USD: '',
  TRIAL_DAILY: '',
  VERCEL_ENV: '',
  VERCEL_URL: '',
  VERCEL_BRANCH_URL: '',
  VERCEL_PROJECT_PRODUCTION_URL: '',
})
