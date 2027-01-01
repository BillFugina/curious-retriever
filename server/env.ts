import { z } from 'zod'
import { EFFORTS } from './agent/model.js'

/** An empty string in .env or the Vercel dashboard means "not set". */
const optional = <T extends z.ZodType>(inner: T) => z.preprocess((v) => (v === '' ? undefined : v), inner.optional())

const schema = z.object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  BETTER_AUTH_SECRET: z.string().min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
  OWNER_EMAIL: z.email('OWNER_EMAIL must be an email address').transform((v) => v.toLowerCase()),
  BETTER_AUTH_URL: optional(z.url()),
  VERCEL_ENV: optional(z.enum(['production', 'preview', 'development'])),
  VERCEL_URL: optional(z.string()),
  VERCEL_BRANCH_URL: optional(z.string()),
  VERCEL_PROJECT_PRODUCTION_URL: optional(z.string()),
  RESEND_API_KEY: optional(z.string()),
  EMAIL_FROM: optional(z.string()),
  /** Vercel sends it with the daily run. When set, nothing else may start one. */
  CRON_SECRET: optional(z.string()),
  /** Without it the owner's open project page doesn't update by itself; everything else works. */
  ABLY_API_KEY: optional(z.string()),
  /** Stands in for Ably in the browser tests. */
  ABLY_URL: optional(z.url()),
  /** Without it there are no interviews; everything else works. */
  ANTHROPIC_API_KEY: optional(z.string()),
  INTERVIEW_MODEL: optional(z.string()),
  INTERVIEW_EFFORT: optional(z.enum(EFFORTS)),
  /** The most one project's interview may cost, in dollars. */
  INTERVIEW_BUDGET_USD: optional(z.coerce.number().positive()),
  /** The public trial's limits, in dollars and tries. The defaults are in trial-limits.ts. */
  TRIAL_BUDGET_USD: optional(z.coerce.number().positive()),
  TRIAL_MONTHLY_USD: optional(z.coerce.number().positive()),
  TRIAL_DAILY: optional(z.coerce.number().int().positive()),
})

export type Env = z.infer<typeof schema>

export function parseEnv(source: NodeJS.ProcessEnv): Env {
  return schema.parse(source)
}

let cached: Env | undefined

export function env(): Env {
  cached ??= parseEnv(process.env)
  return cached
}

/** The public origin this deployment answers on. */
export function appOrigin(e: Env): string {
  // A preview answers on its own address, even if the public one was set for every environment.
  if (e.BETTER_AUTH_URL && e.VERCEL_ENV !== 'preview') return new URL(e.BETTER_AUTH_URL).origin
  if (e.VERCEL_ENV === 'production' && e.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${e.VERCEL_PROJECT_PRODUCTION_URL}`
  }
  if (e.VERCEL_BRANCH_URL) return `https://${e.VERCEL_BRANCH_URL}`
  if (e.VERCEL_URL) return `https://${e.VERCEL_URL}`
  return 'http://localhost:5173'
}

/** Where the owner's agent connects. Its access tokens are issued for exactly this address. */
export const mcpResource = (e: Env) => `${appOrigin(e)}/api/mcp`

/** This project's own addresses only, never a wildcard like *.vercel.app. */
export function trustedOrigins(e: Env): string[] {
  const hosts = [e.VERCEL_BRANCH_URL, e.VERCEL_URL, e.VERCEL_PROJECT_PRODUCTION_URL]
  return [...new Set([appOrigin(e), ...hosts.filter((h) => h !== undefined).map((h) => `https://${h}`)])]
}
