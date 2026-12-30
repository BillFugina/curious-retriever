import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useState, type ChangeEvent, type FormEvent } from 'react'
import { Navigate, useParams } from 'react-router'
import { LoadProblem } from '@/components/load-problem'
import { ErrorNote, Screen } from '@/components/screen'
import { SignOut } from '@/components/sign-out'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { ACCEPTED_FILES, readPicked } from '@/lib/read-file'
import { trpc } from '@/lib/trpc'
import { Review } from '@/pages/client/review'
import { TrialSummary } from '@/pages/client/trial-summary'
import { APP_SECTIONS, type ShownLine } from '../../../server/app-summary'
import { LIMITS } from '../../../server/inputs'
import type { AppRouter } from '../../../server/router'
import { TRIAL_ANSWER_LIMIT, TRIAL_QUESTIONS } from '../../../server/trial-limits'

type View = inferRouterOutputs<AppRouter>['client']['interview']
type Question = Extract<View, { stage: 'question' }>

/** Every step returns where the interview now stands, so the page just shows it. */
function useStep(id: string) {
  const queries = useQueryClient()
  const onSuccess = (view: View) => queries.setQueryData(trpc.client.interview.queryKey({ id }), view)
  // After a failure the server may have moved on anyway, so ask again.
  const onError = () => queries.invalidateQueries(trpc.client.interview.queryFilter({ id }))
  return { onSuccess, onError }
}

/** The client's own space. */
export function Interview() {
  const { id = '' } = useParams()
  const me = useQuery(trpc.me.queryOptions())
  const found = useQuery({ ...trpc.client.interview.queryOptions({ id }), enabled: Boolean(me.data) })

  if (me.data === null) return <Navigate to="/" replace />
  // Only before the first answer: a later check that fails mustn't take away what they are typing.
  if (me.isError && !me.data) return <LoadProblem error={me.error} retry={() => me.refetch()} />
  if (!found.data) {
    if (found.isError) return <LoadProblem error={found.error} retry={() => found.refetch()} />
    return <Screen title="One moment…" />
  }
  return <Stage id={id} view={found.data} />
}

function Stage({ id, view: now }: { id: string; view: View }) {
  // While they type a correction, the page stays as it was, even if the interview has been opened again.
  const [typing, setTyping] = useState(false)
  const [settled, setSettled] = useState(now)
  if (!typing && settled !== now) setSettled(now)
  const view = typing ? settled : now
  const step = useStep(id)
  const start = useMutation(trpc.client.start.mutationOptions(step))
  const finish = useMutation(trpc.client.finish.mutationOptions(step))
  const { clientName, projectName, ownerName } = view
  const changes = view.kind === 'changes'
  const about = projectName || (changes ? 'your app' : 'your software project')
  const hi = clientName ? `Hi ${clientName}` : 'Hi there'

  if (start.isPending) return <Waiting />

  if (view.stage === 'question') return <Asking key={view.number} id={id} view={view} />

  if (view.stage === 'finished') {
    return view.trial ? (
      <TrialSummary id={id} />
    ) : (
      <Review key={view.round} id={id} closing={view.closing} typing={setTyping} />
    )
  }
  if (view.stage === 'unavailable') {
    return (
      <Screen title={hi} hint={`This is your space for ${about}. The questions aren’t ready yet.`} action={<SignOut />}>
        <p className="leading-6">
          There’s nothing for you to do yet. Come back later, or ask {ownerName} when they’ll open.
        </p>
      </Screen>
    )
  }
  if (view.stage === 'budget' && view.trial) {
    return (
      <Screen title="That’s as far as this try goes" hint="Your answers are saved." action={<SignOut />}>
        <ErrorNote message={finish.error?.message} />
        <Button disabled={finish.isPending} onClick={() => finish.mutate({ id })}>
          {finish.isPending ? 'Writing it up…' : 'See what we heard'}
        </Button>
      </Screen>
    )
  }
  if (view.stage === 'budget') {
    return (
      <Screen title="Let’s pause here" hint="Your answers are saved." action={<SignOut />}>
        <p className="leading-6">Please tell {ownerName} that the interview has paused. They can take it from here.</p>
      </Screen>
    )
  }

  const first = view.stage === 'intro'
  const app = view.stage === 'intro' ? view.app : undefined
  const again = !first && view.round > 1
  if (first && view.trial) {
    return (
      <Screen
        title="Ready when you are"
        hint={`About ${TRIAL_QUESTIONS} questions. The first asks what your idea is.`}
        action={<SignOut />}
      >
        <ErrorNote message={start.error?.message} />
        <Button onClick={() => start.mutate({ id })}>{start.isError ? 'Try again' : 'Start'}</Button>
      </Screen>
    )
  }
  const readApp = first && app
  return (
    <Screen
      title={
        readApp
          ? `${hi}. Here’s your app today`
          : first
            ? hi
            : again
              ? 'A few more questions'
              : 'Your answers are saved'
      }
      hint={
        readApp
          ? `${ownerName} asked us to find out what you’d change.`
          : first
            ? `An AI agent will ask you about ${about}, one question at a time.`
            : again
              ? `${ownerName} would like to hear what’s new about ${about}.`
              : 'Come back whenever you like. We’ll pick up where you left off.'
      }
      action={<SignOut />}
    >
      {readApp && <AppToday lines={app} />}
      {readApp && (
        <p className="leading-6">
          Next, an AI asks a few questions: what works, what gets in the way and what’s missing. If anything above is
          wrong, say so as you answer.
        </p>
      )}
      {first && (
        <ul className="flex list-disc flex-col gap-2 pl-5 leading-6">
          <li>Go at your own pace. You can stop and come back.</li>
          <li>{ownerName} can read what you write.</li>
          <li>What you type and attach goes to Anthropic’s AI, and Anthropic keeps it for 30 days.</li>
          <li>Please don’t type passwords, ID numbers, bank or card details, or anyone’s private records.</li>
        </ul>
      )}
      <ErrorNote message={start.error?.message} />
      <Button onClick={() => start.mutate({ id })}>{start.isError ? 'Try again' : first ? 'Start' : 'Continue'}</Button>
    </Screen>
  )
}

/** What the app does now, as the owner said it is right. */
function AppToday({ lines }: { lines: ShownLine[] }) {
  return (
    <div className="flex flex-col gap-3">
      {APP_SECTIONS.map(({ key, title }) => {
        const some = lines.filter((l) => l.section === key)
        if (!some.length) return null
        return (
          <section key={key} className="flex flex-col">
            <h2 className="font-bold">{title}</h2>
            <ul className="flex flex-col">
              {some.map((line, i) => (
                <li key={i} className="border-b border-track py-2 leading-6 break-words">
                  {line.text}
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}

function Waiting({ saved, last }: { saved?: string; last?: boolean }) {
  return (
    <Screen title={last ? 'One moment…' : 'Fetching your next question…'} dog="small">
      {saved && (
        <div className="rounded-control bg-track/40 px-4.5 py-3.5">
          <p className="text-sm text-muted-foreground">Your answer, saved</p>
          <p className="max-h-40 overflow-y-auto font-semibold break-words whitespace-pre-wrap">{saved}</p>
        </div>
      )}
      <div role="status" className="flex flex-col gap-3">
        <p className="text-muted-foreground">
          {last ? 'Writing up what we heard…' : 'Your next question is on its way.'}
        </p>
        {['w-full', 'w-11/12', 'w-3/5'].map((width) => (
          <div key={width} className={`h-4.5 animate-pulse rounded-sm bg-track motion-reduce:animate-none ${width}`} />
        ))}
      </div>
    </Screen>
  )
}

function Progress({ done, total, current, changes }: Question['progress'] & { changes: boolean }) {
  const now = Math.min(done + 1, total)
  return (
    <div className="flex flex-col gap-2">
      <div
        role="progressbar"
        aria-label="Topics covered"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        className="h-1.5 overflow-hidden rounded-full bg-track"
      >
        <div className="h-full bg-ring" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </div>
      <p className="text-sm break-words text-muted-foreground">
        {/* There are only a few topics about changes, so each one's name leads. */}
        {changes && current ? `${current}: ${now} of ${total}` : `Topic ${now} of ${total}`}
        {!changes && current && `: ${current}`}
      </p>
    </div>
  )
}

/** A trial has a set number of questions, so that's what it counts. */
function TrialProgress({ number }: { number: number }) {
  return (
    <div className="flex flex-col gap-2">
      <div
        role="progressbar"
        aria-label="Questions"
        aria-valuemin={0}
        aria-valuemax={TRIAL_QUESTIONS}
        aria-valuenow={number - 1}
        className="h-1.5 overflow-hidden rounded-full bg-track"
      >
        <div className="h-full bg-ring" style={{ width: `${((number - 1) / TRIAL_QUESTIONS) * 100}%` }} />
      </div>
      <p className="text-sm text-muted-foreground">
        Question {number} of {TRIAL_QUESTIONS}
      </p>
    </div>
  )
}

/** One question, with a few likely answers and room to say it another way. */
function Asking({ id, view }: { id: string; view: Question }) {
  const step = useStep(id)
  const answer = useMutation(trpc.client.answer.mutationOptions(step))
  const pause = useMutation(trpc.client.pause.mutationOptions(step))
  const [choice, setChoice] = useState('')
  const [text, setText] = useState(view.draft)
  const [missing, setMissing] = useState(false)
  const limit = view.trial ? TRIAL_ANSWER_LIMIT : LIMITS.answer
  const last = view.trial && view.number >= TRIAL_QUESTIONS

  const send = (skipped: boolean) => {
    if (!skipped && !choice && !text.trim()) return setMissing(true)
    setMissing(false)
    answer.mutate({
      id,
      answer: { question: view.number, text: skipped ? '' : text, choice: skipped ? '' : choice, skipped },
    })
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    send(false)
  }

  if (answer.isPending) {
    const sent = answer.variables.answer
    return (
      <Waiting
        last={last}
        saved={sent.skipped ? 'Not sure, come back to this' : [sent.choice, sent.text].filter(Boolean).join('\n')}
      />
    )
  }

  return (
    <Screen
      title={view.question}
      hint={view.why}
      action={
        <Button
          variant="link"
          disabled={pause.isPending}
          onClick={() =>
            pause.mutate({
              id,
              question: view.number,
              draft: [choice, text].filter(Boolean).join('\n\n').slice(0, LIMITS.answer),
            })
          }
        >
          Save and exit
        </Button>
      }
      above={
        <>
          {view.trial ? (
            <TrialProgress number={view.number} />
          ) : (
            <Progress {...view.progress} changes={view.kind === 'changes'} />
          )}
          {view.recap.length > 0 && (
            <section className="rounded-control bg-track/40 px-4.5 py-3.5">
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
      <ErrorNote message={answer.error && `That didn’t send. Your answer is still here. ${answer.error.message}`} />
      <ErrorNote message={pause.error?.message} />
      <form noValidate className="flex flex-col gap-4.5" onSubmit={submit}>
        {view.choices.length > 0 && (
          <div role="group" aria-label="Likely answers" className="flex flex-col gap-2.5">
            {view.choices.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={choice === option}
                onClick={() => setChoice(choice === option ? '' : option)}
                className="min-h-14 cursor-pointer rounded-control border-2 border-input px-4.5 py-3 text-left text-[17px] font-semibold break-words outline-none focus-visible:ring-3 focus-visible:ring-ring aria-pressed:border-ring aria-pressed:bg-track/60"
              >
                {option}
              </button>
            ))}
          </div>
        )}
        <label className="flex flex-col gap-2">
          <span className="text-base font-bold">{view.choices.length ? 'Or say it your own way' : 'Your answer'}</span>
          <Textarea
            value={text}
            maxLength={limit}
            aria-invalid={missing || undefined}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        {missing && (
          <p role="alert" className="text-sm leading-5 text-destructive">
            Pick an answer or type one.
          </p>
        )}
        {!view.trial && <Files id={id} view={view} />}
        <Button type="submit">{answer.isError ? 'Try again' : last ? 'Finish' : 'Next question'}</Button>
        <Button type="button" variant="link" onClick={() => send(true)}>
          Not sure, come back to this
        </Button>
      </form>
      <FinishEarly id={id} ownerName={view.ownerName} trial={view.trial} />
    </Screen>
  )
}

function Files({ id, view }: { id: string; view: Question }) {
  const step = useStep(id)
  const attach = useMutation(trpc.client.attach.mutationOptions(step))
  const changes = view.kind === 'changes'
  const remove = useMutation(trpc.client.removeFile.mutationOptions(step))
  const [problem, setProblem] = useState<string | null>(null)

  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0]
    event.target.value = ''
    if (!picked) return
    setProblem(null)
    const read = await readPicked(picked)
    if ('problem' in read) return setProblem(read.problem)
    attach.mutate({ id, question: view.number, file: read.file })
  }

  return (
    <div className="flex flex-col gap-2">
      {view.files.map((file) => (
        <div key={file.id} className="flex flex-wrap items-center justify-between gap-x-4">
          <span className="min-w-0 break-words">{file.name}</span>
          <Button
            type="button"
            variant="link"
            aria-label={`Remove ${file.name}`}
            disabled={remove.isPending}
            onClick={() => remove.mutate({ id, question: view.number, fileId: file.id })}
          >
            Remove
          </Button>
        </div>
      ))}
      <label className="flex min-h-11 cursor-pointer flex-col justify-center">
        <span className="font-bold text-link">
          {attach.isPending ? 'Attaching…' : changes ? 'Attach a picture or file' : 'Attach a blank example'}
        </span>
        <span className="text-sm leading-5 text-muted-foreground">
          {changes
            ? 'A screenshot, PDF or text file that shows what you mean. No real records.'
            : 'A PDF, picture or text file of a form or document. No real records.'}
        </span>
        <input
          type="file"
          className="sr-only"
          accept={ACCEPTED_FILES}
          disabled={attach.isPending}
          onChange={(event) => void pick(event)}
        />
      </label>
      <ErrorNote message={problem ?? attach.error?.message ?? remove.error?.message} />
    </div>
  )
}

/** Two presses, because it can't be undone. */
function FinishEarly({ id, ownerName, trial }: { id: string; ownerName: string; trial: boolean }) {
  const step = useStep(id)
  const finish = useMutation(trpc.client.finish.mutationOptions(step))
  const [asked, setAsked] = useState(false)

  return (
    <div className="mt-4 flex flex-col items-center gap-2 text-center">
      {asked ? (
        <>
          <p className="leading-6">
            {trial
              ? 'Stop here? There are no more questions after this. You’ll see what we heard.'
              : `End the interview? There are no more questions after this. You’ll check what we wrote before ${ownerName} does.`}
          </p>
          <span className="flex gap-4">
            <Button
              variant="link"
              className="text-destructive"
              autoFocus
              disabled={finish.isPending}
              onClick={() => finish.mutate({ id })}
            >
              Yes, I’m done
            </Button>
            <Button variant="link" onClick={() => setAsked(false)}>
              Keep going
            </Button>
          </span>
        </>
      ) : (
        <Button variant="link" className="font-semibold text-muted-foreground" onClick={() => setAsked(true)}>
          I’m done with the interview
        </Button>
      )}
      <ErrorNote message={finish.error?.message} />
    </div>
  )
}
