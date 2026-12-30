import { TRPCError } from '@trpc/server'
import { and, asc, eq, gt, isNull, lt, ne, notExists, or, sql } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { writeSummary } from './agent/summary.js'
import { STANDARD_TOPICS } from './agent/state.js'
import { trialDeclineEmail, trialInviteEmail, trialKnownEmail, trialLinkEmail } from './alert-emails.js'
import { trialRequested } from './alerts.js'
import { schema, type Db } from './db/client.js'
import type { Email } from './email/email.js'
import { appOrigin } from './env.js'
import { alone, interviewRow, LEFT_OPEN, spend, transcriptFor } from './interview.js'
import { hashToken, issueInvitation, withdraw } from './invitations.js'
import { clientProject, type Deps } from './projects.js'
import {
  TRIAL_DAYS,
  TRIAL_EMAILS_DAILY,
  TRIAL_EMAILS_PER_ADDRESS,
  TRIAL_EMAILS_PER_PLACE,
  TRIAL_LINK_MINUTES,
  type TrialStatus,
  type TrialSummary,
} from './trial-limits.js'
import {
  monthSpentUsd,
  ownerAccount,
  setTrialsOpen,
  startedToday,
  trialBudgetOf,
  trialDailyOf,
  trialHash,
  trialMonthlyOf,
  trialOf,
  trialsBlocked,
  trialsOpen,
} from './trial-store.js'

/** The public trial: signing up, its one-page summary, asking to be invited, and the owner's answer. */

const { interview, interviewSession, interviewTopic, project, trial, trialLink, user } = schema

const refuse = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message })
const notSent = () =>
  new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'The email didn’t send, so nothing changed. Try again.' })
const DAY = 24 * 60 * 60 * 1000
const deletedOn = (createdAt: Date) => new Date(createdAt.getTime() + TRIAL_DAYS * DAY)

/** What the front page and the start page need to know. */
export async function trialStatus(deps: Deps) {
  const blocked = await trialsBlocked(deps.db, deps.env)
  const owner = await ownerAccount(deps.db)
  return { open: blocked !== 'closed', full: blocked === 'full', ownerName: owner?.name ?? 'the owner' }
}

/**
 * Emails a link that starts a trial. The answer is the same whatever we know
 * about the address; anything particular goes to the mailbox, not the screen.
 */
export async function signUp(
  deps: Deps,
  address: string,
  ip?: string,
): Promise<{ result: 'sent' | 'closed' | 'full' }> {
  const { db, env } = deps
  const blocked = await trialsBlocked(db, env)
  if (blocked) return { result: blocked }
  if (address === env.OWNER_EMAIL) return { result: 'sent' }

  const ipHash = ip ? trialHash(env, ip) : ''
  const [account] = await db.select({ id: user.id }).from(user).where(eq(user.email, address))
  const [used] = await db
    .select({ id: trial.id })
    .from(trial)
    .where(eq(trial.emailHash, trialHash(env, address)))
  const token = randomBytes(32).toString('base64url')
  const tokenHash = hashToken(token)
  await db.insert(trialLink).values({
    tokenHash,
    email: address,
    ipHash,
    expiresAt: new Date(Date.now() + TRIAL_LINK_MINUTES * 60 * 1000),
    // Counted toward the caps, but never usable.
    usedAt: account || used ? new Date() : null,
  })
  const drop = () => db.delete(trialLink).where(eq(trialLink.tokenHash, tokenHash))

  // Counted with this request in, so several at once can't all slip under a cap.
  const recent = await db
    .select({ email: trialLink.email, ipHash: trialLink.ipHash })
    .from(trialLink)
    .where(gt(trialLink.createdAt, new Date(Date.now() - DAY)))
  // So the form can't be used to fill someone's inbox, or to use up the day's email.
  const over =
    recent.length > TRIAL_EMAILS_DAILY
      ? 'full'
      : recent.filter((r) => r.email === address).length > TRIAL_EMAILS_PER_ADDRESS
        ? 'sent'
        : ipHash && recent.filter((r) => r.ipHash === ipHash).length > TRIAL_EMAILS_PER_PLACE
          ? 'full'
          : null
  if (over) {
    await drop()
    return { result: over }
  }
  const origin = appOrigin(env)
  const words = account || used ? trialKnownEmail(Boolean(account), origin) : trialLinkEmail(`${origin}/try#${token}`)
  try {
    await deps.email.send({ to: address, ...words })
  } catch (error) {
    console.error('[trial] email failed:', error)
    await drop()
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'The email didn’t send. Try again.' })
  }
  return { result: 'sent' }
}

export type TrialView = { ownerName: string } & (
  | { stage: 'none' | 'empty' | 'writing' | 'unwritten' }
  | { stage: 'ready'; summary: TrialSummary; answers: number; status: TrialStatus; deletedOn: Date }
)

/** One they set aside and left open says nothing to sum up. */
const isAnswer = (e: { answer: string }) => e.answer !== LEFT_OPEN

/** What the person trying the app sees once their questions are done. */
export async function trialView(deps: Deps, userId: string, projectId: string): Promise<TrialView> {
  const { ownerName } = await clientProject(deps.db, userId, projectId)
  const found = await trialOf(deps.db, projectId)
  const row = await interviewRow(deps, projectId)
  if (!found || row?.status !== 'finished') return { ownerName, stage: 'none' }
  const answers = (await transcriptFor(deps, projectId)).filter(isAnswer).length
  if (!answers) return { ownerName, stage: 'empty' }
  if (!found.summary) {
    return { ownerName, stage: row.busyUntil && row.busyUntil > new Date() ? 'writing' : 'unwritten' }
  }
  const { summary, status, createdAt } = found
  return { ownerName, stage: 'ready', summary, answers, status, deletedOn: deletedOn(createdAt) }
}

/** A failed try still costs money, so writing again stops this far past a trial's budget. */
const SUMMARY_ROOM_USD = 0.5

/** Writes the summary of a finished trial, once. */
export async function writeTrialSummary(deps: Deps, projectId: string) {
  const { model } = deps
  if (!model) return
  const found = await trialOf(deps.db, projectId)
  if (!found || found.summary) return
  if ((await interviewRow(deps, projectId))?.status !== 'finished') return
  const transcript = await transcriptFor(deps, projectId)
  if (!transcript.some(isAnswer)) return
  await alone(deps, projectId, async (row) => {
    if (row.costMicros >= (trialBudgetOf(deps.env) + SUMMARY_ROOM_USD) * 1e6) return
    if ((await trialOf(deps.db, projectId))?.summary) return
    const written = await writeSummary(model, transcript)
    await spend(deps, projectId, written.costUsd)
    if (!written.ok) return
    await deps.db.update(trial).set({ summary: written.value }).where(eq(trial.projectId, projectId))
    await deps.db
      .update(project)
      .set({ name: written.value.title })
      .where(and(eq(project.id, projectId), eq(project.name, '')))
  })
}

export async function requestInvite(deps: Deps, userId: string, projectId: string) {
  const view = await trialView(deps, userId, projectId)
  if (view.stage !== 'ready') throw refuse('There’s no summary to send yet.')
  const [asked] = await deps.db
    .update(trial)
    .set({ status: 'requested', requestedAt: new Date() })
    .where(and(eq(trial.projectId, projectId), eq(trial.status, 'open')))
    .returning({ id: trial.id })
  if (asked) await trialRequested(deps, projectId)
  return trialView(deps, userId, projectId)
}

/** Only the owner's own. */
const theirs = (ownerId: string) => eq(project.ownerId, ownerId)

export async function trialOverview(deps: Deps, ownerId: string) {
  const requests = await deps.db
    .select({
      projectId: project.id,
      email: project.clientEmail,
      name: project.name,
      requestedAt: trial.requestedAt,
    })
    .from(trial)
    .innerJoin(project, eq(project.id, trial.projectId))
    .where(and(theirs(ownerId), eq(trial.status, 'requested')))
    .orderBy(asc(trial.requestedAt))
  return {
    open: await trialsOpen(deps.db),
    ready: Boolean(deps.model),
    requests,
    today: await startedToday(deps.db),
    daily: trialDailyOf(deps.env),
    spentUsd: await monthSpentUsd(deps.db),
    monthlyUsd: trialMonthlyOf(deps.env),
  }
}

export async function setOpen(deps: Deps, ownerId: string, open: boolean) {
  await setTrialsOpen(deps.db, open)
  return trialOverview(deps, ownerId)
}

async function findRequest(deps: Deps, ownerId: string, projectId: string) {
  const [found] = await deps.db
    .select({ trial, project })
    .from(trial)
    .innerJoin(project, eq(project.id, trial.projectId))
    .where(and(theirs(ownerId), eq(project.id, projectId)))
  if (!found?.trial.summary || (found.trial.status !== 'requested' && found.trial.status !== 'declined')) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'That request isn’t here.' })
  }
  return { ...found, summary: found.trial.summary }
}

export async function trialRequest(deps: Deps, ownerId: string, projectId: string) {
  const { trial: found, project: its, summary } = await findRequest(deps, ownerId, projectId)
  return {
    projectId,
    email: its.clientEmail,
    status: found.status,
    requestedAt: found.requestedAt,
    deletedOn: deletedOn(found.createdAt),
    summary,
    exchanges: await transcriptFor(deps, projectId),
  }
}

/** Two presses at once must not send two emails. A claim left by a crash lapses after this. */
const DECIDING_MS = 60 * 1000

/**
 * The owner's yes or no. A yes turns the trial into an ordinary project that
 * carries on from what was said. The email goes first, so a failure changes
 * nothing anyone can see.
 */
export async function decideTrial(deps: Deps, ownerId: string, projectId: string, approve: boolean) {
  const { trial: found, project: its } = await findRequest(deps, ownerId, projectId)
  if (found.status !== 'requested') throw refuse('You’ve already answered this one.')
  const [claimed] = await deps.db
    .update(trial)
    .set({ decidedAt: new Date() })
    .where(
      and(
        eq(trial.id, found.id),
        eq(trial.status, 'requested'),
        or(isNull(trial.decidedAt), lt(trial.decidedAt, new Date(Date.now() - DECIDING_MS))),
      ),
    )
    .returning({ id: trial.id })
  if (!claimed) throw new TRPCError({ code: 'CONFLICT', message: 'Still working on your last step. Give it a moment.' })
  const unclaim = () => deps.db.update(trial).set({ decidedAt: null }).where(eq(trial.id, found.id))
  const send = async (words: Omit<Email, 'to'>) => {
    try {
      await deps.email.send({ to: its.clientEmail, ...words })
    } catch (error) {
      console.error('[trial] email failed:', error)
      await unclaim()
      throw notSent()
    }
  }
  const owner = (await ownerAccount(deps.db))!

  if (!approve) {
    await send(trialDeclineEmail(owner.name, deletedOn(found.createdAt)))
    await deps.db.update(trial).set({ status: 'declined' }).where(eq(trial.id, found.id))
    return { approved: false, email: its.clientEmail }
  }

  if (!its.clientId) throw refuse('Their account is gone, so there is nobody to invite.')
  const promoted = await deps.db
    .update(user)
    .set({ role: 'client' })
    .where(and(eq(user.id, its.clientId), eq(user.role, 'visitor')))
    .returning({ id: user.id })
  const token = await issueInvitation(deps.db, projectId, its.clientId)
  const origin = appOrigin(deps.env)
  try {
    await send(trialInviteEmail(owner.name, `${origin}/invite#${token}`, origin))
  } catch (error) {
    await withdraw(deps.db, token)
    if (promoted.length) await backToVisitor(deps.db, its.clientId, projectId)
    throw error
  }
  await carryOn(deps, projectId)
  // Last: until this lands the project stays a trial, and the owner can press again.
  await deps.db.update(trial).set({ status: 'approved' }).where(eq(trial.id, found.id))
  return { approved: true, email: its.clientEmail }
}

/**
 * Undoes a promotion, unless another invitation reached the same address in the
 * meantime: that link only signs in a client.
 */
async function backToVisitor(db: Db, userId: string, trialProjectId: string) {
  const elsewhere = db
    .select({ one: sql`1` })
    .from(schema.invitation)
    .where(and(eq(schema.invitation.userId, userId), ne(schema.invitation.projectId, trialProjectId)))
  await db
    .update(user)
    .set({ role: 'visitor' })
    .where(and(eq(user.id, userId), notExists(elsewhere)))
}

/** Reopens a finished trial as a full interview. Running it twice changes nothing more. */
async function carryOn(deps: Deps, projectId: string) {
  const have = await deps.db
    .select({ title: interviewTopic.title })
    .from(interviewTopic)
    .where(eq(interviewTopic.projectId, projectId))
  const titles = new Set(have.map((t) => t.title))
  const added = STANDARD_TOPICS.filter((title) => !titles.has(title))
  if (added.length) {
    await deps.db
      .insert(interviewTopic)
      .values(
        added.map((title, i) => ({
          projectId,
          ref: `t${have.length + i + 1}`,
          position: have.length + i,
          title,
          status: 'todo' as const,
        })),
      )
      .onConflictDoNothing()
  }
  // What the trial left open was only unasked for want of questions.
  await deps.db
    .update(interviewTopic)
    .set({ status: 'todo' })
    .where(and(eq(interviewTopic.projectId, projectId), eq(interviewTopic.status, 'open')))
  await deps.db
    .update(interviewSession)
    .set({ endedAt: new Date() })
    .where(and(eq(interviewSession.projectId, projectId), isNull(interviewSession.endedAt)))
  await deps.db.update(interview).set({ status: 'open', closing: '' }).where(eq(interview.projectId, projectId))
  await deps.db
    .update(project)
    .set({ remind: true, invitedAt: new Date(), clientSeenAt: new Date() })
    .where(eq(project.id, projectId))
}
