import { and, asc, eq, gt, inArray, isNotNull, isNull, max } from 'drizzle-orm'
import { answersEmail, quietEmail, reminderEmail, signOffEmail, trialRequestEmail } from './alert-emails.js'
import type { AlertKind, QuietStep } from './alert-kinds.js'
import { schema } from './db/client.js'
import { ownerDocument } from './document.js'
import { EmailRefused, type Email } from './email/email.js'
import { appOrigin } from './env.js'
import { budgetOf, interviewRow } from './interview-store.js'
import { issueInvitation, withdraw } from './invitations.js'
import type { Deps } from './projects.js'
import { ownerInterview } from './steer.js'
import { cleanUpTrials, trialOf } from './trial-store.js'

/**
 * Tells people about the moments that matter. Recording a moment and emailing it
 * are separate steps, and both rest on the alert table, so running anything here
 * twice sends nothing twice.
 */

const { alert, interviewSession, prd, project, user } = schema

const DAY = 24 * 60 * 60 * 1000
export const REMIND_AFTER_DAYS = 3
export const TELL_OWNER_AFTER_DAYS = 7
/** Someone who just walked away is taken to have stopped after this long. */
const STOPPED_AFTER_MS = 4 * 60 * 60 * 1000

type Project = typeof project.$inferSelect

async function findProject(deps: Deps, id: string) {
  const [found] = await deps.db.select().from(project).where(eq(project.id, id))
  return found
}

const labelOf = (p: Project) => p.name || p.clientName || p.clientEmail
const clientOf = (p: Project) => p.clientName || p.clientEmail
const pageOf = (deps: Deps, p: Project) => `${appOrigin(deps.env)}/projects/${p.id}`

/** Records a moment. Null when it was already recorded. */
async function record(deps: Deps, projectId: string, kind: AlertKind, key: string) {
  const [made] = await deps.db
    .insert(alert)
    .values({ projectId, kind, key })
    .onConflictDoNothing()
    .returning({ seq: alert.seq })
  return made?.seq ?? null
}

/** Whether it's safe to try again: the email certainly wasn't sent. */
async function send(deps: Deps, email: Email): Promise<'sent' | 'refused' | 'unknown'> {
  try {
    await deps.email.send(email)
    return 'sent'
  } catch (error) {
    console.error('[alerts] email failed:', error)
    return error instanceof EmailRefused ? 'refused' : 'unknown'
  }
}

/** Sends the owner what they are owed for one project. A refused email stays owed. */
async function sendOwed(deps: Deps, p: Project) {
  const claimed = await deps.db
    .update(alert)
    .set({ sentAt: new Date() })
    .where(
      and(
        eq(alert.projectId, p.id),
        inArray(alert.kind, ['answer_needed', 'sign_off_ready', 'trial_request']),
        isNull(alert.sentAt),
      ),
    )
    .returning({ seq: alert.seq, kind: alert.kind, key: alert.key })
  if (!claimed.length) return
  const owe = (seqs: number[]) => deps.db.update(alert).set({ sentAt: null }).where(inArray(alert.seq, seqs))
  const tried = new Set<number>()

  try {
    const [owner] = await deps.db.select({ email: user.email }).from(user).where(eq(user.id, p.ownerId))
    const deliver = async (rows: typeof claimed, words: { subject: string; text: string }) => {
      for (const r of rows) tried.add(r.seq)
      if ((await send(deps, { to: owner!.email, ...words })) === 'refused') await owe(rows.map((r) => r.seq))
    }
    const answers = claimed.filter((r) => r.kind === 'answer_needed')
    if (answers.length) {
      // What has been settled since it was recorded needs no email.
      const { toSortOut } = await ownerInterview(deps, p.ownerId, p.id)
      const refs = new Set(answers.map((r) => r.key))
      const open = toSortOut.filter((i) => refs.has(i.ref)).map((i) => i.text)
      if (open.length) await deliver(answers, answersEmail(labelOf(p), open, pageOf(deps, p)))
    }
    const requests = claimed.filter((r) => r.kind === 'trial_request')
    if (requests.length) {
      const found = await trialOf(deps.db, p.id)
      // Decided or deleted since: nothing to ask the owner.
      if (found?.status === 'requested' && found.summary) {
        const link = `${appOrigin(deps.env)}/requests/${p.id}`
        const { title, problem } = found.summary
        await deliver(requests, trialRequestEmail(p.clientEmail, title, problem, link))
      }
    }
    const signOffs = claimed.filter((r) => r.kind === 'sign_off_ready')
    if (signOffs.length) {
      const { current } = await ownerDocument(deps, p.ownerId, p.id)
      if (current && !current.signedOffAt && current.checked === current.total) {
        await deliver(
          signOffs,
          signOffEmail(labelOf(p), clientOf(p), p.kind === 'changes' ? null : current.total, pageOf(deps, p)),
        )
      }
    }
  } catch (error) {
    // Failed before anything could be sent for these, or `send` would have caught it.
    await owe(claimed.filter((r) => !tried.has(r.seq)).map((r) => r.seq))
    throw error
  }
}

async function recordAnswersNeeded(deps: Deps, p: Project) {
  const { toSortOut } = await ownerInterview(deps, p.ownerId, p.id)
  for (const item of toSortOut) await record(deps, p.id, 'answer_needed', item.ref)
}

async function recordSignOffReady(deps: Deps, p: Project) {
  const { current } = await ownerDocument(deps, p.ownerId, p.id)
  if (!current || current.signedOffAt || current.checked < current.total) return
  await record(deps, p.id, 'sign_off_ready', String(current.version))
}

/** Signing off can't be repeated, so a sign-off whose event was lost is found again here. */
async function recordSignedOff(deps: Deps, p: Project, now: number) {
  const signed = await deps.db
    .select({ version: prd.version })
    .from(prd)
    .where(and(eq(prd.projectId, p.id), gt(prd.signedOffAt, new Date(now - TELL_OWNER_AFTER_DAYS * DAY))))
  for (const { version } of signed) await record(deps, p.id, 'ready_to_build', String(version))
}

/** A client's action must not fail because an alert did. The daily run picks up what was missed. */
async function quietly(deps: Deps, projectId: string, work: (p: Project) => Promise<void>) {
  try {
    const found = await findProject(deps, projectId)
    // A stranger's trial raises none of these: it isn't the owner's project until invited.
    if (found && !(await trialOf(deps.db, projectId))) await work(found)
  } catch (error) {
    console.error('[alerts] failed:', error)
  }
}

/** Someone who tried the app asked to be invited. A refused email is tried again by the daily run. */
export async function trialRequested(deps: Deps, projectId: string) {
  try {
    const found = await findProject(deps, projectId)
    if (!found) return
    await record(deps, projectId, 'trial_request', 'once')
    await sendOwed(deps, found)
  } catch (error) {
    console.error('[alerts] failed:', error)
  }
}

/** The client saved and left, or the interview ended. */
export const clientStopped = (deps: Deps, projectId: string) =>
  quietly(deps, projectId, async (p) => {
    await recordAnswersNeeded(deps, p)
    await sendOwed(deps, p)
  })

/** The client confirmed a part, which may have been the last one. */
export const partChecked = (deps: Deps, projectId: string) =>
  quietly(deps, projectId, async (p) => {
    await recordSignOffReady(deps, p)
    await sendOwed(deps, p)
  })

export const signedOff = (deps: Deps, projectId: string, version: number) =>
  quietly(deps, projectId, async (p) => {
    await record(deps, p.id, 'ready_to_build', String(version))
  })

/** Where a client is stuck, and since when. Null when nothing is waiting on them. */
async function waitingOn(deps: Deps, p: Project, seen: number) {
  if (!p.invitedAt) return null
  if (!p.openedAt) return { step: 'unopened' as const, key: p.clientEmail, since: p.invitedAt.getTime() }
  const row = await interviewRow(deps, p.id)
  const since = Math.max(seen, row?.reopenedAt?.getTime() ?? 0)
  const round = String(row?.round ?? 1)
  // Without a model, or money for it, there is nothing for them to go on with.
  const paused = !deps.model || (row?.costMicros ?? 0) >= budgetOf(deps) * 1e6
  if (!row || row.status === 'open') return paused ? null : { step: 'stalled' as const, key: round, since }
  const { current } = await ownerDocument(deps, p.ownerId, p.id)
  if (!current) return paused ? null : { step: 'unchecked' as const, key: round, since }
  if (current.signedOffAt || current.checked === current.total) return null
  return { step: 'unchecked' as const, key: round, since }
}

/** "7 of 12 topics done", for the owner. */
async function whereTheyAre(deps: Deps, p: Project, step: QuietStep) {
  if (step === 'unopened') return ''
  if (step === 'unchecked') {
    const { current } = await ownerDocument(deps, p.ownerId, p.id)
    if (p.kind === 'changes') return current ? 'The list isn’t confirmed yet' : 'They haven’t opened the list'
    return current ? `${current.checked} of ${current.total} parts confirmed` : 'They haven’t opened the document'
  }
  const { answered, done, total } = await ownerInterview(deps, p.ownerId, p.id)
  return answered ? `${done} of ${total} topics done` : 'They haven’t answered anything yet'
}

const day = (date: Date) =>
  date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })

async function remindClient(deps: Deps, p: Project, step: QuietStep, key: string) {
  if (!p.clientId) return
  const seq = await record(deps, p.id, `remind_${step}`, key)
  if (seq === null) return
  const [owner] = await deps.db.select({ name: user.name }).from(user).where(eq(user.id, p.ownerId))
  // An extra link: the ones already sent keep working.
  const token = await issueInvitation(deps.db, p.id, p.clientId)
  const answered = step !== 'unopened' && (await ownerInterview(deps, p.ownerId, p.id)).answered > 0
  const words = reminderEmail({
    step,
    clientName: p.clientName,
    projectName: p.name,
    fromName: owner!.name,
    answered,
    changes: p.kind === 'changes',
    link: `${appOrigin(deps.env)}/invite#${token}`,
  })
  const outcome = await send(deps, { to: p.clientEmail, ...words })
  if (outcome === 'refused') {
    await withdraw(deps.db, token)
    await deps.db.delete(alert).where(eq(alert.seq, seq))
  } else {
    await deps.db.update(alert).set({ sentAt: new Date() }).where(eq(alert.seq, seq))
  }
}

async function tellOwner(deps: Deps, p: Project, step: QuietStep, key: string, days: number) {
  const seq = await record(deps, p.id, `quiet_${step}`, key)
  if (seq === null) return
  const [owner] = await deps.db.select({ email: user.email }).from(user).where(eq(user.id, p.ownerId))
  const [reminder] = await deps.db
    .select({ sentAt: alert.sentAt })
    .from(alert)
    .where(
      and(eq(alert.projectId, p.id), eq(alert.kind, `remind_${step}`), eq(alert.key, key), isNotNull(alert.sentAt)),
    )
  const words = quietEmail({
    step,
    client: clientOf(p),
    days,
    answered: (await ownerInterview(deps, p.ownerId, p.id)).answered > 0,
    changes: p.kind === 'changes',
    reminded: reminder?.sentAt ? day(reminder.sentAt) : null,
    where: await whereTheyAre(deps, p, step),
    link: pageOf(deps, p),
  })
  if ((await send(deps, { to: owner!.email, ...words })) === 'refused') {
    await deps.db.delete(alert).where(eq(alert.seq, seq))
  } else {
    await deps.db.update(alert).set({ sentAt: new Date() }).where(eq(alert.seq, seq))
  }
}

/** When the client last did anything, going by the project and its sessions. */
async function lastSeen(deps: Deps, p: Project) {
  const [sessions] = await deps.db
    .select({ at: max(interviewSession.lastActivityAt) })
    .from(interviewSession)
    .where(eq(interviewSession.projectId, p.id))
  const times = [p.invitedAt, p.openedAt, p.clientSeenAt, sessions?.at]
  return Math.max(0, ...times.map((t) => t?.getTime() ?? 0))
}

async function checkProject(deps: Deps, p: Project, now: number) {
  const seen = await lastSeen(deps, p)
  const row = await interviewRow(deps, p.id)
  if (row && (row.status === 'finished' || now - seen >= STOPPED_AFTER_MS)) await recordAnswersNeeded(deps, p)
  if (row) await recordSignOffReady(deps, p)
  await recordSignedOff(deps, p, now)
  await sendOwed(deps, p)

  const waiting = await waitingOn(deps, p, seen)
  if (!waiting) return
  const days = Math.floor((now - waiting.since) / DAY)
  if (days >= TELL_OWNER_AFTER_DAYS) await tellOwner(deps, p, waiting.step, waiting.key, days)
  else if (days >= REMIND_AFTER_DAYS && p.remind) await remindClient(deps, p, waiting.step, waiting.key)
}

/** Once a day: what no action of anyone's would set off, and whatever was missed. */
export async function dailyRun(deps: Deps, now = Date.now()) {
  // A preview works on a copy of the real data, with real addresses in it, and can send email.
  if (deps.env.VERCEL_ENV === 'preview') return { projects: 0, failed: 0 }
  const projects = await deps.db
    .select()
    .from(project)
    .where(isNotNull(project.invitedAt))
    .orderBy(asc(project.createdAt))
  let failed = 0
  for (const p of projects) {
    try {
      // A trial gets no reminders. All it can owe is the email about its request.
      if (await trialOf(deps.db, p.id)) await sendOwed(deps, p)
      else await checkProject(deps, p, now)
    } catch (error) {
      failed += 1
      console.error(`[alerts] project ${p.id}:`, error)
    }
  }
  try {
    await cleanUpTrials(deps.db, now)
  } catch (error) {
    failed += 1
    console.error('[alerts] deleting old trials:', error)
  }
  return { projects: projects.length, failed }
}
