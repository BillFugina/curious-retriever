import type { appRouter } from '../server/router.js'
import type { createCallerFactory } from '../server/trpc.js'

type Client = ReturnType<ReturnType<typeof createCallerFactory<(typeof appRouter)['_def']['record']>>>['client']
type View = Awaited<ReturnType<Client['interview']>>

/** A page the client has open. Like the real one, it goes by what it last showed, until it looks again. */
export async function openPage(client: Client, id: string) {
  let shown: View = await client.interview({ id })
  const show = (view: View) => (shown = view)
  const asked = (number: number) => {
    const all = shown.stage === 'question' ? [shown, ...shown.setAside] : []
    return all.find((q) => q.number === number)
  }
  return {
    look: async () => show(await client.interview({ id })),
    /** The first half of sending an answer. Whether the page would now call it saved. */
    keep: (question: number, text: string, choice = '') =>
      client.save({
        id,
        answer: { question, text, choice, skipped: false, files: asked(question)!.files.map((f) => f.id) },
      }),
    /** The second. */
    answer: async (question: number, text: string, choice = '') =>
      show(
        await client.answer({
          id,
          answer: { question, text, choice, skipped: false, files: asked(question)!.files.map((f) => f.id) },
        }),
      ),
    finish: async () =>
      show(
        await client.finish({ id, setAside: shown.stage === 'question' ? shown.setAside.map((q) => q.number) : [] }),
      ),
  }
}
