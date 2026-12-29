import { z } from 'zod'
import { noteInput, ownerName, projectDetails, projectInput, topicInput } from './inputs.js'
import { peekInvitation } from './invitations.js'
import * as projects from './projects.js'
import { ownerProcedure, protectedProcedure, publicProcedure, router } from './trpc.js'

const byId = z.object({ id: z.uuid() })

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
})

const clientRouter = router({
  projects: protectedProcedure.query(({ ctx }) => projects.clientProjects(ctx.deps.db, ctx.user.id)),
  project: protectedProcedure
    .input(byId)
    .query(({ ctx, input }) => projects.clientProject(ctx.deps.db, ctx.user.id, input.id)),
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
