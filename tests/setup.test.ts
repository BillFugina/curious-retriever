import { describe, expect, it, vi } from 'vitest'
import { migrationPlan } from '../scripts/migrate-plan.js'
import { emailSender } from '../server/email/email.js'
import { appOrigin, parseEnv, trustedOrigins } from '../server/env.js'

const base = { DATABASE_URL: 'postgres://x/y', BETTER_AUTH_SECRET: 's'.repeat(32), OWNER_EMAIL: 'Me@Example.com' }

describe('environment', () => {
  it('lowercases the owner address and treats blank optional values as unset', () => {
    const e = parseEnv({ ...base, RESEND_API_KEY: '', BETTER_AUTH_URL: '' })
    expect(e.OWNER_EMAIL).toBe('me@example.com')
    expect(e.RESEND_API_KEY).toBeUndefined()
  })

  it('trusts only this deployment’s own addresses', () => {
    const e = parseEnv({
      ...base,
      VERCEL_ENV: 'preview',
      VERCEL_BRANCH_URL: 'b.vercel.app',
      VERCEL_URL: 'd.vercel.app',
    })
    expect(appOrigin(e)).toBe('https://b.vercel.app')
    expect(trustedOrigins(e)).toEqual(['https://b.vercel.app', 'https://d.vercel.app'])
  })
})

describe('the public address', () => {
  const BETTER_AUTH_URL = 'https://app.example.com'

  it('is ignored on a preview and used in production', () => {
    const preview = parseEnv({ ...base, BETTER_AUTH_URL, VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: 'b.vercel.app' })
    expect(appOrigin(preview)).toBe('https://b.vercel.app')
    expect(appOrigin(parseEnv({ ...base, BETTER_AUTH_URL, VERCEL_ENV: 'production' }))).toBe(BETTER_AUTH_URL)
  })
})

describe('email without a key', () => {
  const message = { to: 'a@example.com', subject: 's', text: 't' }

  it('logs outside production', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    await emailSender(parseEnv(base)).send(message)
    expect(log).toHaveBeenCalledOnce()
    log.mockRestore()
  })

  it('refuses in production, so links never reach a log', async () => {
    await expect(emailSender(parseEnv({ ...base, VERCEL_ENV: 'production' })).send(message)).rejects.toThrow(
      'RESEND_API_KEY',
    )
  })
})

describe('migrations on Vercel', () => {
  it('fail a preview build that has no database', () => {
    expect(migrationPlan({ VERCEL_ENV: 'preview' }, ['--if-configured']).action).toBe('fail')
  })

  it('fail a preview build that has no owner address', () => {
    const env = { VERCEL_ENV: 'preview', DATABASE_URL: 'postgres://x/y' }
    expect(migrationPlan(env, []).action).toBe('fail')
    expect(migrationPlan({ ...env, OWNER_EMAIL: 'o@example.com' }, []).action).toBe('run')
  })
})
