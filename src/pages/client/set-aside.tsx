import type { inferRouterOutputs } from '@trpc/server'
import { useState } from 'react'
import { ErrorNote, Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/trpc'
import { answerText } from '../../../server/inputs'
import type { AppRouter } from '../../../server/router'

export type View = inferRouterOutputs<AppRouter>['client']['interview']
export type Question = Extract<View, { stage: 'question' }>
export type Asked = Question['setAside'][number]

export type Words = { draft: string; choice: string }
/** `dropped` once they said it can be deleted, so nothing is missed if the question goes without it. */
type Typed = Words & { question: string; dropped: boolean }

export const howMany = (n: number) => (n === 1 ? '1 question' : `${n} questions`)

const asking = (view: View, number: number) =>
  view.stage === 'question' ? [view, ...view.setAside].find((q) => q.number === number) : undefined

/** It went through, though the reply got lost. */
const arrived = (view: Question, number: number, { choice, draft }: Words) => {
  const text = answerText({ choice, text: draft })
  return view.latest.some((e) => e.number === number && e.answer === text)
}

/**
 * What the client has typed and picked here that the server doesn't have, by
 * question, so looking at another one loses nothing. It outlives the question's
 * own screen: if the question moves on without it, the words are still shown.
 */
export function useTyped(id: string, view: View) {
  const [typed, setTyped] = useState<Record<number, Typed>>({})
  const [seen, setSeen] = useState(view)
  if (seen !== view) {
    setSeen(view)
    const entries = view.stage === 'finished' ? [] : Object.entries(typed)
    setTyped(
      Object.fromEntries(
        entries.filter(([number, words]) => {
          const q = asking(view, Number(number))
          if (q) return q.draft !== words.draft || q.choice !== words.choice
          if (view.stage !== 'question') return true
          return !words.dropped && !arrived(view, Number(number), words)
        }),
      ),
    )
  }
  const forget = (number: number) =>
    setTyped((all) => Object.fromEntries(Object.entries(all).filter(([n]) => Number(n) !== number)))

  return {
    of: (q: Asked): Words => typed[q.number] ?? q,
    set: (q: Asked, words: Partial<Words>) => {
      const { draft, choice } = typed[q.number] ?? q
      setTyped({ ...typed, [q.number]: { draft, choice, ...words, question: q.question, dropped: false } })
    },
    forget,
    /**
     * What was sent and may not have arrived, back where it was, unless something
     * has been typed there since. Safe to call from a screen since left.
     */
    restore: (q: Asked, words: Words) =>
      setTyped((all) =>
        all[q.number] ? all : { ...all, [q.number]: { ...words, question: q.question, dropped: false } },
      ),
    clear: () => setTyped({}),
    drop: (number: number) =>
      setTyped((all) => (all[number] ? { ...all, [number]: { ...all[number], dropped: true } } : all)),
    /** What the page was still asking for, until `next` showed that it had been answered elsewhere. */
    missed: (next: View) =>
      next.stage === 'question' &&
      Object.entries(typed).some(
        ([number, { draft, choice }]) =>
          (draft || choice) && asking(view, Number(number)) && !asking(next, Number(number)),
      ),
    /** Has the server keep all of it. */
    save: async () => {
      let next: View | undefined
      for (const [number, { draft, choice }] of Object.entries(typed)) {
        next = await api.client.keep.mutate({ id, question: Number(number), draft, choice })
      }
      return next
    },
    unsaved: Object.keys(typed).length > 0,
    /** Typed for a question that has since been answered in another tab, or replaced. */
    stranded:
      view.stage === 'question'
        ? Object.entries(typed)
            .map(([number, words]) => ({ ...words, number: Number(number) }))
            // Put back after the view that shows it arrived, it isn't stranded.
            .filter((w) => (w.draft || w.choice) && !asking(view, w.number) && !arrived(view, w.number, w))
        : [],
  }
}

export type TypedWords = ReturnType<typeof useTyped>

/** Words that have nowhere to go, to copy or let go of. */
export function Stranded({ typed }: { typed: TypedWords }) {
  return typed.stranded.map(({ number, question, choice, draft }) => (
    <section key={number} role="status" className="flex flex-col rounded-control bg-track/40 px-4.5 py-3.5">
      <h2 className="text-sm font-bold text-muted-foreground">
        This wasn’t sent. The question has moved on, maybe in another tab.
      </h2>
      <p className="mt-1 leading-6 font-bold break-words">{question}</p>
      <p className="max-h-40 overflow-y-auto leading-6 break-words whitespace-pre-wrap">
        {[choice, draft].filter(Boolean).join('\n')}
      </p>
      <Button type="button" variant="link" className="self-start" onClick={() => typed.forget(number)}>
        OK, hide this
      </Button>
    </section>
  ))
}

/** Everything waiting to be come back to, with what is there so far. */
export function SetAsideList({
  questions,
  typed,
  problem,
  open,
  back,
}: {
  questions: Asked[]
  typed: TypedWords
  problem?: string
  open: (number: number) => void
  back: () => void
}) {
  return (
    <Screen
      title="Set aside"
      hint="We’ll come back to these before the end. You can also answer one now."
      action={
        <Button variant="link" onClick={back}>
          Back to my question
        </Button>
      }
    >
      <ErrorNote message={problem} />
      <ul className="flex flex-col gap-2.5">
        {questions.map((q, i) => {
          const { choice, draft } = typed.of(q)
          const soFar = [choice, draft, ...q.files.map((f) => f.name)].filter(Boolean).join(' · ')
          return (
            <li key={q.number}>
              <button
                type="button"
                autoFocus={i === 0}
                onClick={() => open(q.number)}
                className="flex min-h-14 w-full cursor-pointer flex-col gap-1 rounded-control border-2 border-input px-4.5 py-3 text-left break-words outline-none focus-visible:ring-3 focus-visible:ring-ring"
              >
                <span className="w-full text-[17px] leading-6 font-semibold">{q.question}</span>
                <span className="line-clamp-2 w-full text-sm leading-5 text-muted-foreground">
                  {q.returned ? 'We couldn’t read what you sent.' : soFar || 'Nothing typed yet'}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </Screen>
  )
}
