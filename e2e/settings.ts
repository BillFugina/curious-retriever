import { throwaway } from '../tests/throwaway.js'

/** Where the browser tests run. They erase every table, so only a throwaway database will do. */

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
  DATABASE_URL: throwaway('E2E_DATABASE_URL', ['browser', 'e2e']),
  BETTER_AUTH_SECRET: 'browser-tests-only-not-a-real-secret',
  BETTER_AUTH_URL: APP_URL,
  OWNER_EMAIL: OWNER.email,
  ANTHROPIC_API_KEY: 'stand-in',
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${MODEL_PORT}`,
  API_PORT: String(API_PORT),
  // A stand-in for Ably, beside the model's.
  ABLY_API_KEY: 'stand.in:not-a-secret',
  ABLY_URL: `http://127.0.0.1:${MODEL_PORT}/ably`,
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
