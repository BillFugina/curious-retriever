import { TRPCError } from '@trpc/server'
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, ne, notExists, or, sql } from 'drizzle-orm'
import type { z } from 'zod'
import type { ProjectKind } from './app-summary.js'
import type { Model } from './agent/model.js'
import { REMINDER_KINDS } from './alert-kinds.js'
import { schema, type Db } from './db/client.js'
import type { EmailSender } from './email/email.js'
import { appOrigin, type Env } from './env.js'
import type { LiveUpdates } from './live.js'
import { LIMITS, type noteInput, type projectDetails, type projectInput, type topicInput } from './inputs.js'
import { INVITATION_DAYS, issueInvitation, retireOlder, withdraw } from './invitations.js'
import { trialOf } from './trial-store.js'

const {
  project,
  projectNote,
  projectTopic,
  ownerQuestion,
  ownerAnswer,
  invitation,
  user,
  exchange,
  alert,
  trial,
  existingApp,
} = schema

export interface Deps {
  db: Db
  env: Env
  email: EmailSender
  /** The interviewer's model. Absent when no key is set. */
  model?: Model
  /** Tells an open project page that something changed. Absent when no key is set. */
  live?: LiveUpdates
  /** How a repository is downloaded. Only tests swap it. */
  fetch?: typeof fetch
}

const notFound = () => new TRPCError({ code: 'NOT_FOUND', message: 'That project isn’t here.' })
const refuse = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message })

/**
 * Every owner action goes through this, so nobody can touch a project that isn't
 * theirs. A stranger's trial isn't one of the owner's projects until invited.
 */
export async function ownProject(db: Db, ownerId: string, id: string) {
  const [found] = await db
    .select()
    .from(project)
    .where(and(eq(project.id, id), eq(project.ownerId, ownerId)))
  if (!found || (await trialOf(db, id))) throw notFound()
  return found
}

function notTheOwner(env: Env, clientEmail: string) {
  if (clientEmail === env.OWNER_EMAIL) throw refuse('That’s your own owner address. Use the client’s.')
}

export async function createProject(
  { db, env }: Deps,
  ownerId: string,
  input: z.infer<typeof projectInput>,
): Promise<{ id: string }> {
  notTheOwner(env, input.clientEmail)
  const [created] = await db
    .insert(project)
    .values({ ownerId, ...input })
    .returning({ id: project.id })
  return created!
}

export function listProjects(db: Db, ownerId: string) {
  return db
    .select({
      id: project.id,
      name: project.name,
      kind: project.kind,
      clientName: project.clientName,
      clientEmail: project.clientEmail,
      invitedAt: project.invitedAt,
      openedAt: project.openedAt,
    })
    .from(project)
    .leftJoin(trial, and(eq(trial.projectId, project.id), ne(trial.status, 'approved')))
    .where(and(eq(project.ownerId, ownerId), isNull(trial.id)))
    .orderBy(desc(project.createdAt))
}

export async function getProject(db: Db, ownerId: string, id: string) {
  const found = await ownProject(db, ownerId, id)
  const notes = await db
    .select()
    .from(projectNote)
    .where(eq(projectNote.projectId, id))
    .orderBy(asc(projectNote.createdAt))
  const topics = await db
    .select()
    .from(projectTopic)
    .where(eq(projectTopic.projectId, id))
    .orderBy(asc(projectTopic.createdAt))
  const [owner] = await db.select({ name: user.name }).from(user).where(eq(user.id, ownerId))
  const [reminder] = await db
    .select({ kind: alert.kind, sentAt: alert.sentAt })
    .from(alert)
    .where(and(eq(alert.projectId, id), inArray(alert.kind, [...REMINDER_KINDS]), isNotNull(alert.sentAt)))
    .orderBy(desc(alert.sentAt))
    .limit(1)
  return {
    project: found,
    notes,
    topics,
    ownerName: owner?.name ?? '',
    reminder: reminder ?? null,
    /** For changes to an app: whether there is a summary the owner has said is right, to invite with. */
    appChecked: found.kind === 'changes' && (await checkedApp(db, id)) !== null,
  }
}

export async function setReminders(db: Db, ownerId: string, id: string, remind: boolean) {
  await ownProject(db, ownerId, id)
  await db.update(project).set({ remind }).where(eq(project.id, id))
}

/** A new address takes the project away from the old one until a fresh invitation is sent. */
export async function updateProject(
  { db, env }: Deps,
  ownerId: string,
  id: string,
  input: z.infer<typeof projectDetails>,
) {
  notTheOwner(env, input.clientEmail)
  const found = await ownProject(db, ownerId, id)
  if (found.clientEmail === input.clientEmail) {
    await db.update(project).set(input).where(eq(project.id, id))
    return
  }
  // The interview belongs to whoever gave the answers, so it can't be handed to someone else.
  const [asked] = await db.select({ number: exchange.number }).from(exchange).where(eq(exchange.projectId, id)).limit(1)
  if (asked) throw refuse('The interview has started with this client. For someone else, make a new project.')
  // Access goes first: if the second statement fails, no old link still points at an open project.
  await db
    .update(project)
    .set({ ...input, clientId: null, invitedAt: null, openedAt: null, clientSeenAt: null })
    .where(eq(project.id, id))
  await db.delete(invitation).where(eq(invitation.projectId, id))
  // Nor were the new one's reminders used up by the old one's.
  await db.delete(alert).where(and(eq(alert.projectId, id), inArray(alert.kind, [...REMINDER_KINDS])))
}

/**
 * Removes a project for good. What is kept about it hangs off its row, so the database takes that with it.
 * The client's sign-in goes too, unless another project uses it.
 */
export async function deleteProject(db: Db, ownerId: string, id: string) {
  const found = await ownProject(db, ownerId, id)
  // A try the owner approved keeps its row, so that address still gets only one. Its words about the idea go.
  await db.update(trial).set({ summary: null }).where(eq(trial.projectId, id))
  const elsewhere = db
    .select({ id: project.id })
    .from(project)
    .where(and(ne(project.id, id), or(eq(project.clientId, user.id), eq(project.clientEmail, user.email))))
  // The account goes first: should this stop halfway, the project is still listed and can be deleted again.
  await db.delete(user).where(
    and(
      or(eq(user.email, found.clientEmail), found.clientId ? eq(user.id, found.clientId) : undefined),
      // Never an owner, past or present: theirs would take their projects with it. A former one keeps two factors.
      ne(user.role, 'owner'),
      sql`${user.twoFactorEnabled} is not true`,
      notExists(elsewhere),
    ),
  )
  await db.delete(project).where(eq(project.id, id))
}

export async function addNote(db: Db, ownerId: string, id: string, input: z.infer<typeof noteInput>) {
  await ownProject(db, ownerId, id)
  const [{ total }] = (await db.select({ total: count() }).from(projectNote).where(eq(projectNote.projectId, id))) as [
    { total: number },
  ]
  if (total >= LIMITS.notes) throw refuse(`A project holds up to ${LIMITS.notes} notes. Remove one first.`)
  await db.insert(projectNote).values({ projectId: id, ...input })
}

const thisNote = (projectId: string, noteId: string) =>
  and(eq(projectNote.id, noteId), eq(projectNote.projectId, projectId))

export async function setNotePrivate(db: Db, ownerId: string, id: string, noteId: string, isPrivate: boolean) {
  await ownProject(db, ownerId, id)
  await db.update(projectNote).set({ private: isPrivate }).where(thisNote(id, noteId))
}

export async function removeNote(db: Db, ownerId: string, id: string, noteId: string) {
  await ownProject(db, ownerId, id)
  await db.delete(projectNote).where(thisNote(id, noteId))
}

export async function addTopic(db: Db, ownerId: string, id: string, input: z.infer<typeof topicInput>) {
  await ownProject(db, ownerId, id)
  const [{ total }] = (await db
    .select({ total: count() })
    .from(projectTopic)
    .where(eq(projectTopic.projectId, id))) as [{ total: number }]
  if (total >= LIMITS.topics) throw refuse(`A project holds up to ${LIMITS.topics} topics. Remove one first.`)
  await db.insert(projectTopic).values({ projectId: id, ...input })
}

export async function removeTopic(db: Db, ownerId: string, id: string, topicId: string) {
  await ownProject(db, ownerId, id)
  await db.delete(projectTopic).where(and(eq(projectTopic.id, topicId), eq(projectTopic.projectId, id)))
}

/** The account a client signs in to. Creating it here is the only way a client account comes to exist. */
async function clientAccount(db: Db, name: string, address: string) {
  await db
    .insert(user)
    .values({ id: crypto.randomUUID(), name, email: address, emailVerified: true, role: 'client' })
    .onConflictDoNothing()
  const [found] = await db.select().from(user).where(eq(user.email, address))
  if (!found || found.role === 'owner') throw refuse('That’s your own owner address. Use the client’s.')
  // A former owner keeps their second factor, so an emailed link must never sign them in.
  if (found.twoFactorEnabled) throw refuse('That account uses two-factor sign-in, so it can’t be a client.')
  if (found.role !== 'client') await db.update(user).set({ role: 'client' }).where(eq(user.id, found.id))
  return found
}

/** Reads well with nothing but an address, and gets more personal with each detail the owner gave. */
function invitationEmail(
  { name, about, clientName, kind }: { name: string; about: string; clientName: string; kind: ProjectKind },
  fromName: string,
  link: string,
  origin: string,
) {
  const changes = kind === 'changes'
  return {
    subject: `${fromName} invited you to chat about ${name || (changes ? 'your app' : 'your software project')}`,
    text: [
      clientName ? `Hi ${clientName},` : 'Hi,',
      changes
        ? `${fromName} is inviting you to chat with an AI agent about what you’d change in your app, so ${fromName} can help you make it happen.`
        : `${fromName} is inviting you to chat with an AI agent about your software project, so ${fromName} can help you make it happen.`,
      name && `Project: ${name}`,
      about && `How ${fromName} describes it: ${about}`,
      `You go at your own pace, and you can stop and come back. ${fromName} can read what you write.`,
      `Start here:\n${link}`,
      `The link works once, for ${INVITATION_DAYS} days. After that, ask for a new one at ${origin} with this email address.`,
    ]
      .filter(Boolean)
      .join('\n\n'),
  }
}

export const CHECK_APP_FIRST = 'First say that the summary of what the app does today is right.'

/** What the client and the interview are told the app does today, or null before the owner has said. */
export async function checkedApp(db: Db, id: string) {
  const [found] = await db.select({ lines: existingApp.checked }).from(existingApp).where(eq(existingApp.projectId, id))
  return found?.lines ?? null
}

/**
 * Emails the client a link into their project. Sending again replaces the old
 * link. The project opens to them only once the email has been accepted.
 */
export async function sendInvitation({ db, env, email }: Deps, ownerId: string, id: string, fromName: string) {
  const found = await ownProject(db, ownerId, id)
  notTheOwner(env, found.clientEmail)
  // The client's first screen is the summary, so there has to be one the owner has read.
  if (found.kind === 'changes' && !(await checkedApp(db, id))) throw refuse(CHECK_APP_FIRST)
  await db.update(user).set({ name: fromName }).where(eq(user.id, ownerId))
  const client = await clientAccount(db, found.clientName, found.clientEmail)
  const token = await issueInvitation(db, id, client.id)
  const origin = appOrigin(env)
  try {
    await email.send({
      to: found.clientEmail,
      ...invitationEmail(found, fromName, `${origin}/invite#${token}`, origin),
    })
  } catch (error) {
    console.error('[invite] email failed:', error)
    await withdraw(db, token)
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: 'The email didn’t send, so nothing changed for your client. Try again.',
    })
  }
  await retireOlder(db, id, token)
  await db
    .update(project)
    .set({ clientId: client.id, invitedAt: new Date() })
    // If the address was changed while the email was going out, leave the project closed.
    .where(and(eq(project.id, id), eq(project.clientEmail, found.clientEmail)))
}

/** A client sees a project only when it is theirs and they were invited. */
const theirs = (clientId: string) => and(eq(project.clientId, clientId), isNotNull(project.invitedAt))

const forClient = {
  id: project.id,
  name: project.name,
  kind: project.kind,
  clientName: project.clientName,
  ownerName: user.name,
}

export function clientProjects(db: Db, clientId: string) {
  return db
    .select(forClient)
    .from(project)
    .innerJoin(user, eq(user.id, project.ownerId))
    .where(theirs(clientId))
    .orderBy(desc(project.invitedAt))
}

/** For the client who opens it, which is noted as when they were last seen. */
export async function clientProject(db: Db, clientId: string, id: string) {
  const now = new Date()
  const [found] = await db
    .update(project)
    .set({ clientSeenAt: now, openedAt: sql`coalesce(${project.openedAt}, ${now.toISOString()}::timestamptz)` })
    .from(user)
    .where(and(eq(project.id, id), theirs(clientId), eq(user.id, project.ownerId)))
    .returning({ ...forClient, openedAt: project.openedAt })
  if (!found) throw notFound()
  const { openedAt, ...shown } = found
  return { ...shown, firstOpen: openedAt?.getTime() === now.getTime() }
}

/** The topics the owner asked for. */
export async function topicsWanted(db: Db, id: string) {
  const found = await db
    .select({ text: projectTopic.text })
    .from(projectTopic)
    .where(eq(projectTopic.projectId, id))
    .orderBy(asc(projectTopic.createdAt))
  return found.map((t) => t.text)
}

/**
 * What the interviewer and the reviewer may be told about a project. Both get it
 * from here and nowhere else, so a private note can't reach either one.
 */
export async function agentContext(db: Db, id: string) {
  const [row] = await db
    .select({ name: project.name, about: project.about, kind: project.kind })
    .from(project)
    .where(eq(project.id, id))
  if (!row) throw notFound()
  const { kind, ...found } = row
  // For changes to an app, what it does today. A new project's context says nothing of it.
  const app = kind === 'changes' ? ((await checkedApp(db, id)) ?? []) : undefined
  const notes = await db
    .select({ title: projectNote.title, body: projectNote.body })
    .from(projectNote)
    .where(and(eq(projectNote.projectId, id), eq(projectNote.private, false)))
    .orderBy(asc(projectNote.createdAt))
  const topics = await topicsWanted(db, id)
  // The owner's questions are here so that adding or removing one opens a new session.
  const questions = await db
    .select({ id: ownerQuestion.id, text: ownerQuestion.text, topic: ownerQuestion.topic })
    .from(ownerQuestion)
    .where(eq(ownerQuestion.projectId, id))
    .orderBy(asc(ownerQuestion.createdAt), asc(ownerQuestion.id))
  // And what the owner settled, so the next answer opens a session that knows it.
  const answers = await db
    .select({ id: ownerAnswer.id })
    .from(ownerAnswer)
    .where(eq(ownerAnswer.projectId, id))
    .orderBy(asc(ownerAnswer.createdAt), asc(ownerAnswer.id))
  return {
    ...found,
    ...(app && { app }),
    notes,
    topics,
    ...(questions.length > 0 && { questions }),
    ...(answers.length > 0 && { answers: answers.map((a) => a.id) }),
  }
}
