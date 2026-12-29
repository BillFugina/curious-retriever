import { and, count, eq, gt, lt, ne, sql } from 'drizzle-orm'
import { createHmac } from 'node:crypto'
import { schema, type Db } from './db/client.js'
import type { Env } from './env.js'
import { TRIAL_BUDGET_USD, TRIAL_DAILY, TRIAL_DAYS, TRIAL_MONTHLY_USD } from './trial-limits.js'

/** What the rest of the server needs to know about trials. */

const { project, setting, trial, trialLink, trialSpend, user } = schema

export const trialBudgetOf = (env: Env) => env.TRIAL_BUDGET_USD ?? TRIAL_BUDGET_USD
export const trialMonthlyOf = (env: Env) => env.TRIAL_MONTHLY_USD ?? TRIAL_MONTHLY_USD
export const trialDailyOf = (env: Env) => env.TRIAL_DAILY ?? TRIAL_DAILY

/** Keyed, so a copy of the database alone can't be checked against a list of addresses. */
export const trialHash = (env: Env, value: string) =>
  createHmac('sha256', env.BETTER_AUTH_SECRET).update(`trial:${value.toLowerCase()}`).digest('hex')

/** The trial behind a project, until the owner invites them. Then it's an ordinary project. */
export async function trialOf(db: Db, projectId: string) {
  const [found] = await db
    .select()
    .from(trial)
    .where(and(eq(trial.projectId, projectId), ne(trial.status, 'approved')))
  return found ?? null
}

const month = (now: Date) => now.toISOString().slice(0, 7)

export async function monthSpentUsd(db: Db, now = new Date()) {
  const [found] = await db
    .select()
    .from(trialSpend)
    .where(eq(trialSpend.month, month(now)))
  return (found?.costMicros ?? 0) / 1e6
}

export const addTrialSpend = (db: Db, costUsd: number, now = new Date()) =>
  db
    .insert(trialSpend)
    .values({ month: month(now), costMicros: Math.ceil(costUsd * 1e6) })
    .onConflictDoUpdate({
      target: trialSpend.month,
      set: { costMicros: sql`${trialSpend.costMicros} + excluded.cost_micros` },
    })

/** Tries started in the last 24 hours. */
export async function startedToday(db: Db, now = Date.now()) {
  const [found] = await db
    .select({ total: count() })
    .from(trial)
    .where(gt(trial.createdAt, new Date(now - 24 * 60 * 60 * 1000)))
  return found!.total
}

const OPEN = 'trials_open'

/** Off until the owner switches it on. */
export async function trialsOpen(db: Db) {
  const [found] = await db.select().from(setting).where(eq(setting.key, OPEN))
  return found?.value === 'yes'
}

export async function setTrialsOpen(db: Db, open: boolean) {
  const value = open ? 'yes' : 'no'
  await db.insert(setting).values({ key: OPEN, value }).onConflictDoUpdate({ target: setting.key, set: { value } })
}

/** Why a new try can't start, or null when one can. */
export async function trialsBlocked(db: Db, env: Env): Promise<'closed' | 'full' | null> {
  // Without a key there is nobody to interview them.
  if (!env.ANTHROPIC_API_KEY || !(await trialsOpen(db))) return 'closed'
  if ((await startedToday(db)) >= trialDailyOf(env)) return 'full'
  if ((await monthSpentUsd(db)) >= trialMonthlyOf(env)) return 'full'
  return null
}

/** The owner's name as a stranger reads it. The account starts out named "Owner". */
export async function ownerAccount(db: Db) {
  const [found] = await db.select().from(user).where(eq(user.role, 'owner'))
  if (!found) return null
  return { id: found.id, email: found.email, name: found.name === 'Owner' ? 'the owner' : found.name }
}

/** Deletes what an uninvited trial left behind once its time is up, and old sign-up links. */
export async function cleanUpTrials(db: Db, now = Date.now()) {
  const day = 24 * 60 * 60 * 1000
  const old = await db
    .select({ id: trial.id, projectId: trial.projectId, clientId: project.clientId })
    .from(trial)
    .innerJoin(project, eq(project.id, trial.projectId))
    .where(and(ne(trial.status, 'approved'), lt(trial.createdAt, new Date(now - TRIAL_DAYS * day))))
  for (const { id, projectId, clientId } of old) {
    // The summary goes first: should this stop halfway, the next run still finds the project.
    await db.update(trial).set({ summary: null }).where(eq(trial.id, id))
    // The account goes with it, unless the address has since been invited to something else.
    if (clientId) {
      const [other] = await db
        .select({ id: project.id })
        .from(project)
        .where(and(eq(project.clientId, clientId), ne(project.id, projectId!)))
        .limit(1)
      // Whatever its role says: an invitation that got halfway may have made it a client. Never the owner.
      if (!other) await db.delete(user).where(and(eq(user.id, clientId), ne(user.role, 'owner')))
    }
    await db.delete(project).where(eq(project.id, projectId!))
  }
  await db.delete(trialLink).where(lt(trialLink.createdAt, new Date(now - 2 * day)))
  return old.length
}
