import { useMutation } from '@tanstack/react-query'
import { useState, type FormEvent, type ReactNode } from 'react'
import { ErrorNote, Screen, Title } from '@/components/screen'
import { Sheet } from '@/components/sheet'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/trpc'
import { Files } from '@/pages/client/interview-files'
import { FinishEarly } from '@/pages/client/interview-finish'
import { at, problemWith, revisionOf, show, useStep } from '@/pages/client/interview-step'
import { Waiting } from '@/pages/client/interview-waiting'
import { Stranded, type Asked, type Question, type TypedWords, type View } from '@/pages/client/set-aside'
import { LIMITS } from '../../../server/inputs'
import { TRIAL_ANSWER_LIMIT } from '../../../server/trial-limits'

/** A trial has a set number of questions, so that's what it counts. */
function Progress({ view: { trial, kind, progress } }: { view: Question }) {
  const { done, total, current } = progress
  const now = Math.min(done + 1, total)
  const topic =
    // There are only a few topics about changes, so each one's name leads.
    kind === 'changes' && current
      ? `${current}: ${now} of ${total}`
      : `Topic ${now} of ${total}${current && `: ${current}`}`
  return (
    <div className="flex flex-col gap-2">
      <div
        role="progressbar"
        aria-label={trial ? 'Questions' : 'Topics covered'}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        className="h-2 overflow-hidden rounded-full bg-track"
      >
        <div className="h-full bg-ring" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </div>
      <p className="text-sm break-words text-muted-foreground">{trial ? `Question ${now} of ${total}` : topic}</p>
    </div>
  )
}

/** One question, with a few likely answers and room to say it another way. */
export function Asking({
  id,
  view,
  asked,
  typed,
  exit,
  problem,
  leaving,
  showList,
  goBack,
  goThrough,
}: {
  id: string
  view: Question
  /** The question on screen, or one set aside that they opened. */
  asked: Asked
  typed: TypedWords
  exit: ReactNode
  problem?: string
  /** Being saved, so nothing more can be typed that wouldn't be. */
  leaving: boolean
  showList: () => void
  goBack: () => void
  goThrough: () => void
}) {
  const step = useStep(id)
  const { number } = asked
  const { draft: text, choice } = typed.of(asked)
  const settled = {
    ...step,
    onSuccess: (next: View) => {
      typed.forget(number)
      step.onSuccess(next)
    },
  }
  type Sending = { draft: string; choice: string; skipped: boolean }
  /** The last one the server said it had stored. */
  const [stored, setStored] = useState<Sending>()
  const answer = useMutation({
    ...settled,
    mutationFn: async (sending: Sending) => {
      // Stored first, so it can be called saved through the long part. What is stored is then what is sent.
      const kept = await typed.keep(number, sending)
      setStored(sending)
      try {
        return await api.client.answer.mutate({
          id,
          revision: revisionOf(kept),
          question: number,
          skipped: sending.skipped,
        })
      } catch (error) {
        show(id, kept)
        throw error
      }
    },
  })
  const leaveOpen = useMutation({
    ...settled,
    mutationFn: () => api.client.leaveOpen.mutate({ ...at(id), question: number }),
  })
  const [missing, setMissing] = useState(false)
  const [sure, setSure] = useState(false)
  const limit = view.trial ? TRIAL_ANSWER_LIMIT : LIMITS.answer
  const opened = asked !== view
  // One they had set aside, whether they opened it or it came back.
  const again = opened || view.back !== ''
  const others = view.setAside.length

  const send = (skipped: boolean) => {
    if (!skipped && !choice && !text.trim()) return setMissing(true)
    setMissing(false)
    answer.mutate({ draft: text, choice, skipped })
  }
  /** Here or as last saved. */
  const somethingHere = choice || text || asked.choice || asked.draft || asked.files.length > 0
  const giveUp = () => {
    typed.letGo(number)
    leaveOpen.mutate()
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    send(false)
  }

  const setting = answer.variables?.skipped
  const failed = problemWith(answer.error)
  const pending = answer.isPending || leaveOpen.isPending
  /** Until a file is in, or off, it isn't settled what would be sent. */
  const [filing, setFiling] = useState(false)
  const busy = pending || leaving || filing
  // Set aside, it is still to be answered, so nothing is written up yet.
  const next = setting && asked.next === 'summary' ? 'moment' : asked.next
  if (pending && next !== 'moment') {
    if (answer.isPending && setting) return <Waiting next={next} aside={asked.question} />
    // What went, whatever this page or another has put in the box since.
    const sent = answer.isPending ? answer.variables : undefined
    const sending = sent && [sent.choice, sent.draft].filter(Boolean).join('\n')
    // That very one: a try still waiting its turn has had no word yet.
    return <Waiting next={next} sending={sending} saved={answer.isPending && stored === answer.variables} />
  }

  return (
    <Screen
      place={opened ? `aside ${number}` : `question ${view.back}${view.number}`}
      action={exit}
      above={
        <>
          {again ? (
            <Again asked={asked} opened={opened} others={others} busy={busy} goBack={goBack} />
          ) : (
            <div className="flex flex-col">
              <Progress view={view} />
              {others > 0 && (
                <Button variant="link" className="self-end" onClick={showList}>
                  Set aside ({others})
                </Button>
              )}
            </div>
          )}
          <Stranded typed={typed} />
          {!opened && view.recap.length > 0 && !again && (
            <section className="rounded-control bg-note px-4.5 py-3.5">
              <h2 className="text-sm font-bold text-muted-foreground">Where we are</h2>
              <ul className="mt-1 flex flex-col gap-1 leading-6 break-words">
                {view.recap.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </section>
          )}
        </>
      }
    >
      <ErrorNote
        message={
          failed &&
          (setting
            ? `That didn’t go through. What you typed is still here. ${failed}`
            : `That didn’t send. Your answer is still here. ${failed}`)
        }
      />
      <ErrorNote message={problemWith(leaveOpen.error) ?? problem} />
      <form noValidate className="flex flex-col gap-4.5" onSubmit={submit}>
        <Sheet>
          <Title title={asked.question} hint={asked.why} />
          {asked.choices.length > 0 && (
            <div role="group" aria-label="Likely answers" className="flex flex-col gap-2.5">
              {asked.choices.map((option) => (
                <button
                  key={option}
                  type="button"
                  disabled={busy}
                  aria-pressed={choice === option}
                  onClick={() => typed.set(asked, { choice: choice === option ? '' : option })}
                  className="min-h-13 cursor-pointer rounded-control border-2 border-input bg-paper px-4 py-3 text-left text-[17px] font-semibold break-words aria-pressed:border-[2.5px] aria-pressed:border-ring aria-pressed:bg-tint"
                >
                  {option}
                </button>
              ))}
            </div>
          )}
          <label className="flex flex-col gap-2">
            <span className="text-base font-bold">
              {asked.choices.length ? 'Or say it your own way' : 'Your answer'}
            </span>
            <Textarea
              value={text}
              maxLength={limit}
              readOnly={busy}
              aria-invalid={missing || undefined}
              onChange={(event) => typed.set(asked, { draft: event.target.value })}
            />
          </label>
          {missing && (
            <p role="alert" className="text-sm leading-5 text-destructive">
              Pick an answer or type one.
            </p>
          )}
          {!view.trial && <Files id={id} view={view} asked={asked} busy={busy} setFiling={setFiling} />}
        </Sheet>
        <Button type="submit" disabled={busy}>
          {pending
            ? 'One moment…'
            : answer.isError && !setting
              ? 'Try again'
              : again
                ? 'Send answer'
                : asked.next === 'summary'
                  ? 'Finish'
                  : 'Next question'}
        </Button>
        {!again && (
          <Button type="button" variant="link" disabled={busy} onClick={() => send(true)}>
            Not sure, come back to this
          </Button>
        )}
        {again && !sure && (
          <Button
            type="button"
            variant="link"
            disabled={busy}
            // Only what would be deleted needs a second press.
            onClick={() => (somethingHere ? setSure(true) : giveUp())}
          >
            I still don’t know
          </Button>
        )}
        {again && sure && (
          <div className="flex flex-col items-center gap-2 text-center">
            <p className="leading-6">Leave this one open? What you put here will be deleted, not sent.</p>
            <span className="flex gap-4">
              <Button
                type="button"
                variant="link"
                className="text-destructive"
                autoFocus
                disabled={busy}
                onClick={giveUp}
              >
                Yes, leave it open
              </Button>
              <Button type="button" variant="link" onClick={() => setSure(false)}>
                Keep it
              </Button>
            </span>
          </div>
        )}
      </form>
      {!opened && <FinishEarly id={id} view={view} goThrough={goThrough} />}
    </Screen>
  )
}

/** Over a question they had set aside: why it is here again, and the way back if they opened it themselves. */
function Again({
  asked,
  opened,
  others,
  busy,
  goBack,
}: {
  asked: Asked
  opened: boolean
  others: number
  busy: boolean
  goBack: () => void
}) {
  return (
    <section className="rounded-control bg-note px-4.5 py-3.5 leading-6">
      <p className="font-bold">
        {opened
          ? 'You set this aside earlier.'
          : `Back to what you set aside. ${others ? `${others} more after this one.` : 'This is the last one.'}`}
      </p>
      {asked.returned && (
        <p role="status">
          We couldn’t read what you sent. Try putting it another way{asked.files.length > 0 && ', or take the file off'}
          .
        </p>
      )}
      {opened && (
        <Button variant="link" className="px-0" autoFocus disabled={busy} onClick={goBack}>
          Back to my question
        </Button>
      )}
    </section>
  )
}
