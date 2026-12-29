import { z } from 'zod'
import {
  answerInput,
  fileInput,
  LIMITS,
  noteInput,
  ownerName,
  projectDetails,
  projectInput,
  questionInput,
  settleInput,
  topicInput,
} from './inputs.js'
import * as alerts from './alerts.js'
import { agentEvents, connectedApps, disconnectApp } from './connections.js'
import * as documents from './document.js'
import { mcpResource } from './env.js'
import * as interviews from './interview.js'
import { peekInvitation } from './invitations.js'
import { PART_KEYS } from './parts.js'
import * as projects from './projects.js'
import * as steer from './steer.js'
import { ownerProcedure, protectedProcedure, publicProcedure, router } from './trpc.js'

const byId = z.object({ id: z.uuid() })
const version = byId.extend({ version: z.number().int().positive() })
const part = version.extend({ key: z.enum(PART_KEYS) })

/** An answer or a new session can end the interview, which the owner may need to hear about. */
async function thenAlert<T extends interviews.View>(deps: projects.Deps, id: string, shown: Promise<T>) {
  const view = await shown
  if (view.stage === 'finished') await alerts.clientStopped(deps, id)
  return view
}

const ownerRouter = router({
  projects: ownerProcedure.query(({ ctx }) => projects.listProjects(ctx.deps.db, ctx.user.id)),
  project: ownerProcedure
    .input(byId)
    .query(({ ctx, input }) => projects.getProject(ctx.deps.db, ctx.user.id, input.id)),
  createProject: ownerProcedure
    .input(projectInput)
    .mutation(({ ctx, input }) => projects.createProject(ctx.deps, ctx.user.id, input)),
  updateProject: ownerProcedure
    .input(byId.extend(projectDetails.shape))
    .mutation(({ ctx, input: { id, ...details } }) => projects.updateProject(ctx.deps, ctx.user.id, id, details)),
  addNote: ownerProcedure
    .input(byId.extend(noteInput.shape))
    .mutation(({ ctx, input: { id, ...note } }) => projects.addNote(ctx.deps.db, ctx.user.id, id, note)),
  setNotePrivate: ownerProcedure
    .input(byId.extend({ noteId: z.uuid(), private: z.boolean() }))
    .mutation(({ ctx, input }) =>
      projects.setNotePrivate(ctx.deps.db, ctx.user.id, input.id, input.noteId, input.private),
    ),
  removeNote: ownerProcedure
    .input(byId.extend({ noteId: z.uuid() }))
    .mutation(({ ctx, input }) => projects.removeNote(ctx.deps.db, ctx.user.id, input.id, input.noteId)),
  addTopic: ownerProcedure
    .input(byId.extend(topicInput.shape))
    .mutation(({ ctx, input: { id, ...topic } }) => projects.addTopic(ctx.deps.db, ctx.user.id, id, topic)),
  removeTopic: ownerProcedure
    .input(byId.extend({ topicId: z.uuid() }))
    .mutation(({ ctx, input }) => projects.removeTopic(ctx.deps.db, ctx.user.id, input.id, input.topicId)),
  invite: ownerProcedure
    .input(byId.extend({ fromName: ownerName }))
    .mutation(({ ctx, input }) => projects.sendInvitation(ctx.deps, ctx.user.id, input.id, input.fromName)),
  document: ownerProcedure
    .input(byId)
    .query(({ ctx, input }) => documents.ownerDocument(ctx.deps, ctx.user.id, input.id)),
  writeDocument: ownerProcedure
    .input(byId)
    .mutation(({ ctx, input }) => documents.writeForOwner(ctx.deps, ctx.user.id, input.id)),
  draftDocument: ownerProcedure
    .input(byId)
    .mutation(({ ctx, input }) => documents.draftSoFar(ctx.deps, ctx.user.id, input.id)),
  exportDocument: ownerProcedure
    .input(version)
    .mutation(({ ctx, input }) => documents.exportDocument(ctx.deps, ctx.user.id, input.id, input.version)),
  signOff: ownerProcedure.input(version).mutation(async ({ ctx, input }) => {
    const document = await documents.signOff(ctx.deps, ctx.user.id, input.id, input.version)
    await alerts.signedOff(ctx.deps, input.id, input.version)
    return document
  }),
  setReminders: ownerProcedure
    .input(byId.extend({ remind: z.boolean() }))
    .mutation(({ ctx, input }) => projects.setReminders(ctx.deps.db, ctx.user.id, input.id, input.remind)),
  reopen: ownerProcedure.input(byId).mutation(({ ctx, input }) => documents.reopen(ctx.deps, ctx.user.id, input.id)),
  interview: ownerProcedure
    .input(byId)
    .query(({ ctx, input }) => steer.ownerInterview(ctx.deps, ctx.user.id, input.id)),
  transcript: ownerProcedure
    .input(byId)
    .query(({ ctx, input }) => steer.ownerTranscript(ctx.deps, ctx.user.id, input.id)),
  file: ownerProcedure
    .input(byId.extend({ fileId: z.uuid() }))
    .mutation(({ ctx, input }) => steer.ownerFile(ctx.deps, ctx.user.id, input.id, input.fileId)),
  addQuestion: ownerProcedure
    .input(byId.extend(questionInput.shape))
    .mutation(({ ctx, input: { id, ...question } }) => steer.addQuestion(ctx.deps, ctx.user.id, id, question)),
  removeQuestion: ownerProcedure
    .input(byId.extend({ questionId: z.uuid() }))
    .mutation(({ ctx, input }) => steer.removeQuestion(ctx.deps, ctx.user.id, input.id, input.questionId)),
  answerOpen: ownerProcedure
    .input(byId.extend({ ref: z.string().min(1).max(20), ...settleInput.shape }))
    .mutation(({ ctx, input: { id, ref, ...answer } }) => steer.answerOpen(ctx.deps, ctx.user.id, id, ref, answer)),
  agent: ownerProcedure.query(async ({ ctx }) => ({
    address: mcpResource(ctx.deps.env),
    apps: await connectedApps(ctx.deps.db, ctx.user.id),
    events: await agentEvents(ctx.deps.db, ctx.user.id),
  })),
  disconnectApp: ownerProcedure
    .input(z.object({ clientId: z.string().min(1).max(200) }))
    .mutation(({ ctx, input }) => disconnectApp(ctx.deps.db, ctx.user.id, input.clientId)),
})

const clientRouter = router({
  projects: protectedProcedure.query(({ ctx }) => projects.clientProjects(ctx.deps.db, ctx.user.id)),
  project: protectedProcedure
    .input(byId)
    .query(({ ctx, input }) => projects.clientProject(ctx.deps.db, ctx.user.id, input.id)),
  interview: protectedProcedure.input(byId).query(({ ctx, input }) => interviews.view(ctx.deps, ctx.user.id, input.id)),
  start: protectedProcedure
    .input(byId)
    .mutation(({ ctx, input }) => thenAlert(ctx.deps, input.id, interviews.start(ctx.deps, ctx.user.id, input.id))),
  answer: protectedProcedure
    .input(byId.extend({ answer: answerInput }))
    .mutation(({ ctx, input }) =>
      thenAlert(ctx.deps, input.id, interviews.answer(ctx.deps, ctx.user.id, input.id, input.answer)),
    ),
  pause: protectedProcedure
    .input(byId.extend({ question: z.number().int().positive(), draft: z.string().max(LIMITS.answer) }))
    .mutation(async ({ ctx, input }) => {
      const view = await interviews.pause(ctx.deps, ctx.user.id, input.id, input.question, input.draft)
      await alerts.clientStopped(ctx.deps, input.id)
      return view
    }),
  finish: protectedProcedure
    .input(byId)
    .mutation(({ ctx, input }) => thenAlert(ctx.deps, input.id, interviews.finish(ctx.deps, ctx.user.id, input.id))),
  attach: protectedProcedure
    .input(byId.extend({ question: z.number().int().positive(), file: fileInput }))
    .mutation(({ ctx, input }) => interviews.attach(ctx.deps, ctx.user.id, input.id, input.question, input.file)),
  removeFile: protectedProcedure
    .input(byId.extend({ question: z.number().int().positive(), fileId: z.uuid() }))
    .mutation(({ ctx, input }) => interviews.removeFile(ctx.deps, ctx.user.id, input.id, input.question, input.fileId)),
  document: protectedProcedure
    .input(byId)
    .query(({ ctx, input }) => documents.clientDocument(ctx.deps, ctx.user.id, input.id)),
  writeDocument: protectedProcedure
    .input(byId)
    .mutation(({ ctx, input }) => documents.writeForClient(ctx.deps, ctx.user.id, input.id)),
  checkPart: protectedProcedure
    .input(part.extend({ revision: z.number().int().positive() }))
    .mutation(async ({ ctx, input: { id, ...which } }) => {
      const document = await documents.checkPart(ctx.deps, ctx.user.id, id, which)
      await alerts.partChecked(ctx.deps, id)
      return document
    }),
  fixPart: protectedProcedure
    .input(part.extend({ correction: z.string().trim().min(1, 'Say what should change.').max(LIMITS.answer) }))
    .mutation(({ ctx, input: { id, ...which } }) => documents.fixPart(ctx.deps, ctx.user.id, id, which)),
})

export const appRouter = router({
  me: publicProcedure.query(({ ctx }) =>
    ctx.user ? { email: ctx.user.email, role: ctx.user.role, twoFactorEnabled: ctx.user.twoFactorEnabled } : null,
  ),
  /** Public: the token itself is the secret. A POST, so it stays out of server logs. */
  invitation: publicProcedure
    .input(z.object({ token: z.string().min(20).max(100) }))
    .mutation(({ ctx, input }) => peekInvitation(ctx.deps.db, input.token)),
  owner: ownerRouter,
  client: clientRouter,
})

export type AppRouter = typeof appRouter
