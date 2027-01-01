import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import { APP_SECTION_KEYS } from './app-summary.js'
import * as apps from './existing-app.js'
import {
  answerInput,
  appLineInput,
  appSourcesInput,
  email,
  fileInput,
  keptInput,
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
import { ALL_KEYS } from './parts.js'
import { listProjects } from './project-list.js'
import * as projects from './projects.js'
import * as steer from './steer.js'
import * as trials from './trial.js'
import { ownerProcedure, protectedProcedure, publicProcedure, router } from './trpc.js'

const byId = z.object({ id: z.uuid() })
const version = byId.extend({ version: z.number().int().positive() })
const part = version.extend({ key: z.enum(ALL_KEYS) })
/** The correction that was kept when they started this one. */
const seen = z.string().max(LIMITS.answer)
const shownLine = z.object({ label: z.string().max(120), text: z.string().max(2000) })

/**
 * An answer or a new session can end the interview, which the owner may need to
 * hear about. A trial ends in its summary instead.
 */
async function thenAlert<T extends interviews.View>(deps: projects.Deps, id: string, shown: Promise<T>) {
  const view = await shown
  if (view.stage !== 'finished') return view
  if (view.trial) {
    // The answers are in either way. The summary page offers to write it again.
    await trials.writeTrialSummary(deps, id).catch((error) => console.error('[trial] summary failed:', error))
  } else {
    await alerts.clientStopped(deps, id)
  }
  return view
}

const ownerRouter = router({
  projects: ownerProcedure.query(({ ctx }) => listProjects(ctx.deps.db, ctx.user.id)),
  project: ownerProcedure
    .input(byId)
    .query(({ ctx, input }) => projects.getProject(ctx.deps.db, ctx.user.id, input.id)),
  createProject: ownerProcedure
    .input(projectInput)
    .mutation(({ ctx, input }) => projects.createProject(ctx.deps, ctx.user.id, input)),
  updateProject: ownerProcedure
    .input(byId.extend(projectDetails.shape))
    .mutation(({ ctx, input: { id, ...details } }) => projects.updateProject(ctx.deps, ctx.user.id, id, details)),
  deleteProject: ownerProcedure
    .input(byId)
    .mutation(({ ctx, input }) => projects.deleteProject(ctx.deps.db, ctx.user.id, input.id)),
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
  app: ownerProcedure.input(byId).query(({ ctx, input }) => apps.ownerApp(ctx.deps, ctx.user.id, input.id)),
  saveAppSources: ownerProcedure
    .input(byId.extend(appSourcesInput.shape))
    .mutation(({ ctx, input: { id, ...typed } }) => apps.saveSources(ctx.deps, ctx.user.id, id, typed)),
  addAppFile: ownerProcedure
    .input(byId.extend({ file: fileInput }))
    .mutation(({ ctx, input }) => apps.addFile(ctx.deps, ctx.user.id, input.id, input.file)),
  removeAppFile: ownerProcedure
    .input(byId.extend({ fileId: z.uuid() }))
    .mutation(({ ctx, input }) => apps.removeFile(ctx.deps, ctx.user.id, input.id, input.fileId)),
  readApp: ownerProcedure
    .input(byId.extend({ skipRepo: z.boolean().default(false) }))
    .mutation(({ ctx, input }) => apps.readApp(ctx.deps, ctx.user.id, input.id, input)),
  addAppLine: ownerProcedure
    .input(byId.extend({ section: z.enum(APP_SECTION_KEYS), ...appLineInput.shape }))
    .mutation(({ ctx, input }) => apps.addLine(ctx.deps, ctx.user.id, input.id, input.section, input.text)),
  editAppLine: ownerProcedure
    .input(byId.extend({ lineId: z.uuid(), ...appLineInput.shape }))
    .mutation(({ ctx, input }) => apps.editLine(ctx.deps, ctx.user.id, input.id, input.lineId, input.text)),
  removeAppLine: ownerProcedure
    .input(byId.extend({ lineId: z.uuid() }))
    .mutation(({ ctx, input }) => apps.removeLine(ctx.deps, ctx.user.id, input.id, input.lineId)),
  answerAppMismatch: ownerProcedure
    .input(byId.extend({ mismatchId: z.uuid(), built: z.boolean() }))
    .mutation(({ ctx, input }) => apps.answerMismatch(ctx.deps, ctx.user.id, input.id, input.mismatchId, input.built)),
  confirmApp: ownerProcedure
    .input(byId.extend({ revision: z.number().int().nonnegative() }))
    .mutation(({ ctx, input }) => apps.confirm(ctx.deps, ctx.user.id, input.id, input.revision)),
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
  /** For listening to one project's changes. Null when live updates are off. */
  liveToken: ownerProcedure.input(byId).query(async ({ ctx, input }) => {
    await projects.ownProject(ctx.deps.db, ctx.user.id, input.id)
    return ctx.deps.live?.subscribeToken(input.id, ctx.user.id) ?? null
  }),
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
  trials: ownerProcedure.query(({ ctx }) => trials.trialOverview(ctx.deps, ctx.user.id)),
  setTrialsOpen: ownerProcedure
    .input(z.object({ open: z.boolean() }))
    .mutation(({ ctx, input }) => trials.setOpen(ctx.deps, ctx.user.id, input.open)),
  trialRequest: ownerProcedure
    .input(byId)
    .query(({ ctx, input }) => trials.trialRequest(ctx.deps, ctx.user.id, input.id)),
  decideTrial: ownerProcedure
    .input(byId.extend({ approve: z.boolean() }))
    .mutation(({ ctx, input }) => trials.decideTrial(ctx.deps, ctx.user.id, input.id, input.approve)),
  disconnectApp: ownerProcedure
    .input(z.object({ clientId: z.string().min(1).max(200) }))
    .mutation(({ ctx, input }) => disconnectApp(ctx.deps.db, ctx.user.id, input.clientId)),
})

/** A step in the interview. It comes with the revision its page shows, which one from before this can't know. */
const stepProcedure = protectedProcedure
  .use(async ({ getRawInput, next }) => {
    const input = await getRawInput()
    if (typeof input === 'object' && input && 'revision' in input) return next()
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'This page is from before an update. Copy anything you’ve typed, then reload it.',
    })
  })
  .input(byId.extend({ revision: z.string().max(100) }))

const clientRouter = router({
  projects: protectedProcedure.query(({ ctx }) => projects.clientProjects(ctx.deps.db, ctx.user.id)),
  project: protectedProcedure
    .input(byId)
    .query(({ ctx, input }) => projects.clientProject(ctx.deps.db, ctx.user.id, input.id)),
  interview: protectedProcedure.input(byId).query(({ ctx, input }) => interviews.view(ctx.deps, ctx.user.id, input.id)),
  start: protectedProcedure
    .input(byId)
    .mutation(({ ctx, input }) => thenAlert(ctx.deps, input.id, interviews.start(ctx.deps, ctx.user.id, input.id))),
  keep: stepProcedure
    .input(keptInput)
    .mutation(({ ctx, input: { id, revision, ...typed } }) =>
      interviews.keep(ctx.deps, ctx.user.id, id, revision, typed),
    ),
  answer: stepProcedure
    .input(answerInput)
    .mutation(({ ctx, input: { id, revision, ...given } }) =>
      thenAlert(ctx.deps, id, interviews.answer(ctx.deps, ctx.user.id, id, revision, given)),
    ),
  pause: stepProcedure.mutation(async ({ ctx, input: { id, revision } }) => {
    const view = await interviews.pause(ctx.deps, ctx.user.id, id, revision)
    await alerts.clientStopped(ctx.deps, id)
    return view
  }),
  leaveOpen: stepProcedure
    .input(z.object({ question: z.number().int().positive() }))
    .mutation(({ ctx, input: { id, revision, question } }) =>
      thenAlert(ctx.deps, id, interviews.leaveOpen(ctx.deps, ctx.user.id, id, revision, question)),
    ),
  finish: stepProcedure.mutation(({ ctx, input: { id, revision } }) =>
    thenAlert(ctx.deps, id, interviews.finish(ctx.deps, ctx.user.id, id, revision)),
  ),
  attach: stepProcedure
    .input(z.object({ question: z.number().int().positive(), file: fileInput }))
    .mutation(({ ctx, input: { id, revision, question, file } }) =>
      interviews.attach(ctx.deps, ctx.user.id, id, revision, question, file),
    ),
  removeFile: stepProcedure
    .input(z.object({ fileId: z.uuid() }))
    .mutation(({ ctx, input: { id, revision, fileId } }) =>
      interviews.removeFile(ctx.deps, ctx.user.id, id, revision, fileId),
    ),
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
  orderChanges: protectedProcedure
    .input(version.extend({ lines: z.array(shownLine).min(1).max(400) }))
    .mutation(({ ctx, input: { id, ...order } }) => documents.orderChanges(ctx.deps, ctx.user.id, id, order)),
  checkList: protectedProcedure
    .input(version.extend({ parts: z.array(z.object({ key: z.enum(ALL_KEYS), revision: z.number().int() })) }))
    .mutation(async ({ ctx, input: { id, ...seen } }) => {
      const document = await documents.checkList(ctx.deps, ctx.user.id, id, seen)
      await alerts.partChecked(ctx.deps, id)
      return document
    }),
  saveCorrection: protectedProcedure
    .input(part.extend({ seen, sent: z.uuid().optional(), draft: z.string().max(LIMITS.answer) }))
    .mutation(async ({ ctx, input: { id, ...which } }) => {
      const document = await documents.saveCorrection(ctx.deps, ctx.user.id, id, which)
      // Deleting the last one can be what makes it ready to sign off.
      if (!which.draft.trim()) await alerts.partChecked(ctx.deps, id)
      return document
    }),
  fixPart: protectedProcedure
    .input(
      part.extend({
        seen: seen.optional(),
        sent: z.uuid().optional(),
        revision: z.number().int().positive().optional(),
        correction: z.string().trim().min(1, 'Say what should change.').max(LIMITS.answer),
      }),
    )
    .mutation(({ ctx, input: { id, ...which } }) => documents.fixPart(ctx.deps, ctx.user.id, id, which)),
})

const trialRouter = router({
  status: publicProcedure.query(({ ctx }) => trials.trialStatus(ctx.deps)),
  /** Public, and capped in trials.signUp: it sends email to whatever address it's given. */
  signUp: publicProcedure
    .input(z.object({ email }))
    .mutation(({ ctx, input }) => trials.signUp(ctx.deps, input.email, ctx.ip)),
  view: protectedProcedure.input(byId).query(({ ctx, input }) => trials.trialView(ctx.deps, ctx.user.id, input.id)),
  write: protectedProcedure.input(byId).mutation(async ({ ctx, input }) => {
    // Checks whose it is before spending anything on it.
    await trials.trialView(ctx.deps, ctx.user.id, input.id)
    await trials.writeTrialSummary(ctx.deps, input.id)
    return trials.trialView(ctx.deps, ctx.user.id, input.id)
  }),
  request: protectedProcedure
    .input(byId)
    .mutation(({ ctx, input }) => trials.requestInvite(ctx.deps, ctx.user.id, input.id)),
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
  trial: trialRouter,
})

export type AppRouter = typeof appRouter
