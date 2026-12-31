import type { inferRouterOutputs } from '@trpc/server'
import { useState } from 'react'
import { ErrorNote, Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/trpc'
import { at, show } from '@/pages/client/interview-step'
import type { AppRouter } from '../../../server/router'

export type View = inferRouterOutputs<AppRouter>['client']['interview']
export type Question = Extract<View, { stage: 'question' }>
export type Asked = Question['setAside'][number]

export type Words = { draft: string; choice: string }
/** `safe` once the server has it, or they said it can be deleted: nothing is missed if the question goes. */
type Typed = Words & { question: string; safe: boolean }

export const howMany = (n: number) => (n === 1 ? '1 question' : `${n} questions`)

const asking = (view: View, number: number) =>
  view.stage === 'question' ? [view, ...view.setAside].find((q) => q.number === number) : undefined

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
          return view.stage !== 'question' || !words.safe
        }),
      ),
    )
  }
  const markSafe = (number: number) =>
    setTyped((all) => (all[number] ? { ...all, [number]: { ...all[number], safe: true } } : all))
  /** Has the server store words for a question. What it returns isn't shown yet. */
  const keep = async (number: number, { draft, choice }: Words) => {
    const next = await api.client.keep.mutate({ ...at(id), question: number, draft, choice })
    markSafe(number)
    return next
  }
  const forget = (number: number) =>
    setTyped((all) => Object.fromEntries(Object.entries(all).filter(([n]) => Number(n) !== number)))

  return {
    of: (q: Asked): Words => typed[q.number] ?? q,
    set: (q: Asked, words: Partial<Words>) => {
      const { draft, choice } = typed[q.number] ?? q
      setTyped({ ...typed, [q.number]: { draft, choice, ...words, question: q.question, safe: false } })
    },
    forget,
    clear: () => setTyped({}),
    /** They said these can be deleted. */
    letGo: markSafe,
    keep,
    /** Has the server keep all of it, but for words whose question is gone. */
    save: async () => {
      for (const [number, words] of Object.entries(typed)) {
        if (view.stage === 'question' && !asking(view, Number(number))) continue
        show(id, await keep(Number(number), words))
      }
    },
    unsaved: Object.keys(typed).length > 0,
    /** Typed for a question that has since been answered in another tab, or replaced. */
    stranded:
      view.stage === 'question'
        ? Object.entries(typed)
            .map(([number, words]) => ({ ...words, number: Number(number) }))
            .filter((w) => (w.draft || w.choice) && !asking(view, w.number))
        : [],
  }
}

export type TypedWords = ReturnType<typeof useTyped>

/** Words that have nowhere to go, to copy or let go of. */
export function Stranded({ typed }: { typed: TypedWords }) {
  return typed.stranded.map(({ number, question, choice, draft }) => (
    <section key={number} role="status" className="flex flex-col rounded-control bg-note px-4.5 py-3.5">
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
      place="set aside"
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
                className="flex min-h-14 w-full cursor-pointer flex-col gap-1 rounded-control border-2 border-input bg-paper px-4 py-3 text-left break-words"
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
