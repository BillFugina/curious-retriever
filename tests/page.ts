import type { inferRouterInputs } from '@trpc/server'
import type { appRouter } from '../server/router.js'
import type { createCallerFactory } from '../server/trpc.js'

type Router = typeof appRouter
type Caller = ReturnType<ReturnType<typeof createCallerFactory<Router['_def']['record']>>>
type Client = Caller['client']
/** What a page asks of the server. */
type Steps = Pick<Client, 'interview' | 'keep' | 'answer' | 'leaveOpen' | 'pause' | 'finish' | 'attach' | 'removeFile'>
type View = Awaited<ReturnType<Client['interview']>>
type File = inferRouterInputs<Router>['client']['attach']['file']

/**
 * A page the client has open. Like the real one, each step goes with the
 * revision the page last showed, and an answer goes in two halves: the words
 * are kept, then sent. After a refusal it goes on showing the same, until it
 * looks again.
 */
export async function openPage(client: Steps, id: string) {
  let shown = await client.interview({ id })
  const step = async (take: (at: { id: string; revision: string }) => Promise<View>) =>
    (shown = await take({ id, revision: 'revision' in shown ? shown.revision : '' }))
  const keep = (question: number, draft: string, choice = '') =>
    step((at) => client.keep({ ...at, question, draft, choice }))
  const answer = (question: number, skipped = false) => step((at) => client.answer({ ...at, question, skipped }))
  return {
    look: async () => (shown = await client.interview({ id })),
    keep,
    /** Only the second half, with whatever is kept. */
    answer,
    send: async (question: number, text: string, choice = '') => {
      await keep(question, text, choice)
      return answer(question)
    },
    setAside: async (question: number, text = '', choice = '') => {
      await keep(question, text, choice)
      return answer(question, true)
    },
    leaveOpen: (question: number) => step((at) => client.leaveOpen({ ...at, question })),
    pause: () => step((at) => client.pause(at)),
    finish: () => step((at) => client.finish(at)),
    attach: (question: number, file: File) => step((at) => client.attach({ ...at, question, file })),
    removeFile: (fileId: string) => step((at) => client.removeFile({ ...at, fileId })),
  }
}

/**
 * The same caller, with a client who looks before every step, so is never out
 * of date. For the tests that are about something else. `page` opens one that
 * doesn't look by itself.
 */
export function upToDate(caller: Caller) {
  const { client } = caller
  const page = (id: string) => openPage(client, id)
  const steps = {
    keep: async (typed: { id: string; question: number; draft: string; choice?: string }) =>
      (await page(typed.id)).keep(typed.question, typed.draft, typed.choice),
    answer: async ({
      id,
      answer: { question, text, choice, skipped },
    }: {
      id: string
      answer: { question: number; text: string; choice: string; skipped: boolean }
    }) => {
      const open = await page(id)
      return skipped ? open.setAside(question, text, choice) : open.send(question, text, choice)
    },
    leaveOpen: async ({ id, question }: { id: string; question: number }) => (await page(id)).leaveOpen(question),
    /** "Save and exit", which keeps what is typed first. */
    pause: async ({ id, typed }: { id: string; typed?: { question: number; draft: string; choice?: string } }) => {
      const open = await page(id)
      if (typed) await open.keep(typed.question, typed.draft, typed.choice)
      return open.pause()
    },
    finish: async ({ id }: { id: string }) => (await page(id)).finish(),
    attach: async ({ id, question, file }: { id: string; question: number; file: File }) =>
      (await page(id)).attach(question, file),
    removeFile: async ({ id, fileId }: { id: string; fileId: string }) => (await page(id)).removeFile(fileId),
  }
  type UpToDate = Omit<Client, keyof typeof steps> & typeof steps
  // The caller makes its procedures up as they are asked for, so they can't be copied.
  const kept = new Proxy(client, {
    get: (all, name) => (name in steps ? steps[name as keyof typeof steps] : all[name as keyof Client]),
  }) as unknown as UpToDate
  return new Proxy(caller, {
    get: (all, name) => (name === 'client' ? kept : name === 'page' ? page : all[name as keyof Caller]),
  }) as unknown as Omit<Caller, 'client'> & { client: UpToDate; page: typeof page }
}
