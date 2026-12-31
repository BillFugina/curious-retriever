import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ChangeEvent, type ComponentProps, type FormEvent, type ReactNode } from 'react'
import { Navigate, useParams } from 'react-router'
import { LoadProblem } from '@/components/load-problem'
import { ErrorNote, Screen } from '@/components/screen'
import { SignOut } from '@/components/sign-out'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { ACCEPTED_FILES, readPicked } from '@/lib/read-file'
import { useStartAtTop } from '@/lib/start-at-top'
import { newer, why } from '@/lib/steps'
import { api, trpc } from '@/lib/trpc'
import { Review } from '@/pages/client/review'
import {
  howMany,
  SetAsideList,
  Stranded,
  useTyped,
  type Asked,
  type Question,
  type TypedWords,
  type View,
} from '@/pages/client/set-aside'
import { TrialSummary } from '@/pages/client/trial-summary'
import { APP_SECTIONS, type ShownLine } from '../../../server/app-summary'
import { LIMITS } from '../../../server/inputs'
import { TRIAL_ANSWER_LIMIT, TRIAL_QUESTIONS } from '../../../server/trial-limits'

/**
 * Every step returns where the interview now stands, so the page just shows it.
 * They go one at a time, so words saved on the way elsewhere can't land after
 * newer ones. Without a connection they fail at once, rather than seem under way.
 */
function useStep(id: string) {
  const queries = useQueryClient()
  const onSuccess = (view: View) => void queries.setQueryData(trpc.client.interview.queryKey({ id }), view)
  // After a failure the server may have moved on anyway, so ask again. Not waited for: that can take a while too.
  const onError = () => void queries.invalidateQueries(trpc.client.interview.queryFilter({ id }))
  return { onSuccess, onError, scope: { id: `interview-${id}` }, networkMode: 'always' as const }
}

/** The client's own space. */
export function Interview() {
  const { id = '' } = useParams()
  const me = useQuery(trpc.me.queryOptions())
  const found = useQuery({
    ...trpc.client.interview.queryOptions({ id }),
    enabled: Boolean(me.data),
    structuralSharing: newer,
  })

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
  // Here, above every stage, so what they typed outlives a change of stage.
  const typed = useTyped(id, view)
  const start = useMutation({
    ...step,
    mutationFn: async () => {
      // Typed before the page noticed the break: with it kept, the same question comes back.
      await typed.save()
      return api.client.start.mutate({ id })
    },
  })
  const finish = useMutation(trpc.client.finish.mutationOptions(step))
  const { clientName, projectName, ownerName } = view
  const changes = view.kind === 'changes'
  const about = projectName || (changes ? 'your app' : 'your software project')
  const hi = clientName ? `Hi ${clientName}` : 'Hi there'

  if (start.isPending) return <Waiting />

  if (view.stage === 'question') return <Questions id={id} view={view} typed={typed} />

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
        <ErrorNote message={why(finish.error)} />
        <Button disabled={finish.isPending} onClick={() => finish.mutate({ id, setAside: [] })}>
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
        <ErrorNote message={why(start.error)} />
        <Button onClick={() => start.mutate()}>{start.isError ? 'Try again' : 'Start'}</Button>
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
      <ErrorNote message={why(start.error)} />
      <Button onClick={() => start.mutate()}>{start.isError ? 'Try again' : first ? 'Start' : 'Continue'}</Button>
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

/** `sending` is the answer on its way, and `saved` that the server has it. */
function Waiting({
  sending,
  saved,
  aside,
  last,
}: {
  sending?: string
  saved?: boolean
  aside?: string
  last?: boolean
}) {
  return (
    <Screen title={last ? 'One moment…' : 'Fetching your next question…'} dog="small">
      {sending && (
        <div className="rounded-control bg-track/40 px-4.5 py-3.5">
          <p aria-live="polite" className="text-sm text-muted-foreground">
            {saved ? 'Your answer, saved' : 'Sending your answer…'}
          </p>
          <p className="max-h-40 overflow-y-auto font-semibold break-words whitespace-pre-wrap">{sending}</p>
        </div>
      )}
      {aside && (
        <div className="rounded-control bg-track/40 px-4.5 py-3.5">
          <p className="text-sm text-muted-foreground">Setting this aside</p>
          <p className="max-h-40 overflow-y-auto font-semibold break-words">{aside}</p>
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

/** Every question still set aside, counting the one on screen if it is. */
const waiting = ({ back, number, setAside }: Question) => [...(back ? [number] : []), ...setAside.map((q) => q.number)]

/** The question on screen, and the way to those set aside. */
function Questions({ id, view, typed }: { id: string; view: Question; typed: TypedWords }) {
  const step = useStep(id)
  /** The question they came with, the list of those set aside, or one of them. */
  const [look, setLook] = useState<'now' | 'list' | number>('now')
  /** They said they're done, and are going through what they set aside first. */
  const [finishing, setFinishing] = useState(false)
  /** They want to finish without them, and are told what that deletes. */
  const [leaving, setLeaving] = useState(false)
  const keep = useMutation({
    ...step,
    // The question on screen, so a failure is forgotten once they are past it.
    mutationFn: (_: number) => typed.save(),
    onSuccess: (next) => next && step.onSuccess(next),
  })
  const pause = useMutation({
    ...step,
    mutationFn: async () => {
      const kept = await typed.save()
      // Some of it had nowhere to go. They see that first, and can still leave.
      if (kept && typed.missed(kept)) return kept
      return api.client.pause.mutate({ id, question: view.number })
    },
    onSuccess: (next) => {
      if (next.stage !== 'question') typed.clear()
      step.onSuccess(next)
    },
  })
  const { setAside, back } = view
  const opened = typeof look === 'number' ? setAside.find((q) => q.number === look) : undefined
  // Settled, here or in another tab: on to the next one, or back to where they were.
  if (look === 'list' && (back || !setAside.length)) setLook('now')
  if (typeof look === 'number' && !opened) setLook(finishing && setAside[0] ? setAside[0].number : 'now')
  useStartAtTop(String(look))

  const go = (to: typeof look) => {
    keep.mutate(view.number)
    setLook(to)
  }
  const goThrough = () => {
    setFinishing(true)
    if (!back) go(setAside[0]!.number)
  }
  const exit = (
    <Button variant="link" disabled={pause.isPending} onClick={() => pause.mutate()}>
      Save and exit
    </Button>
  )
  const problem =
    why(pause.error) ??
    (keep.error && keep.variables === view.number && typed.unsaved
      ? `What you typed isn’t saved yet, but it’s still here. ${why(keep.error)}`
      : undefined)

  // They asked to stop, so going through these is up to them.
  if (back === 'stopped' && !finishing) {
    const n = waiting(view).length
    return (
      <Screen title="Before you finish" hint={`You set aside ${howMany(n)} to come back to.`} action={exit}>
        <ErrorNote message={problem} />
        <Button onClick={goThrough}>{n === 1 ? 'Go back to it' : 'Go through them'}</Button>
        {leaving ? (
          <LeaveOpen id={id} view={view} />
        ) : (
          <Button variant="link" onClick={() => setLeaving(true)}>
            Finish without {n === 1 ? 'it' : 'them'}
          </Button>
        )}
      </Screen>
    )
  }
  if (look === 'list') {
    return <SetAsideList questions={setAside} typed={typed} problem={problem} open={go} back={() => go('now')} />
  }
  if (finishing && !back && !setAside.length) {
    return (
      <Screen
        title="That’s everything you set aside"
        hint="Ready to finish? There are no more questions after this."
        action={exit}
      >
        <ErrorNote message={problem} />
        <Finish id={id} view={view} />
        <Button variant="link" onClick={() => setFinishing(false)}>
          Keep going with the questions
        </Button>
      </Screen>
    )
  }
  return (
    <Asking
      key={opened ? opened.number : `${back}${view.number}`}
      id={id}
      view={view}
      asked={opened ?? view}
      typed={typed}
      exit={exit}
      problem={problem}
      leaving={pause.isPending}
      showList={() => go('list')}
      goBack={() => {
        setFinishing(false)
        go('now')
      }}
      goThrough={goThrough}
    />
  )
}

/** One question, with a few likely answers and room to say it another way. */
function Asking({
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
  type Sending = Parameters<typeof api.client.answer.mutate>[0]
  /** The last one the server said it had stored. */
  const [stored, setStored] = useState<Sending>()
  const answer = useMutation({
    ...settled,
    // A look since it went may have let go of the words here, and another tab written others in their place.
    onError: (_, { answer: sent }) => {
      if (sent.text || sent.choice) typed.restore(asked, { draft: sent.text, choice: sent.choice })
      step.onError()
    },
    mutationFn: async (input: Sending) => {
      // Stored first, so it can be called saved through the long part. Without that, it goes all the same.
      if (!input.answer.skipped && (await api.client.save.mutate(input).catch(() => false))) setStored(input)
      return api.client.answer.mutate(input)
    },
  })
  const leaveOpen = useMutation(trpc.client.leaveOpen.mutationOptions(settled))
  const [missing, setMissing] = useState(false)
  const [sure, setSure] = useState(false)
  const limit = view.trial ? TRIAL_ANSWER_LIMIT : LIMITS.answer
  const opened = asked !== view
  // One they had set aside, whether they opened it or it came back.
  const again = opened || view.back !== ''
  const others = view.setAside.length
  /** Nothing comes after it, so a trial is written up next. */
  const last = view.trial && !others && !opened && (again || number >= TRIAL_QUESTIONS)

  const send = (skipped: boolean) => {
    if (!skipped && !choice && !text.trim()) return setMissing(true)
    setMissing(false)
    answer.mutate({ id, answer: { question: number, text, choice, skipped, files: asked.files.map((f) => f.id) } })
  }
  /** Here or as last saved. */
  const somethingHere = choice || text || asked.choice || asked.draft || asked.files.length > 0
  const giveUp = () => {
    typed.drop(number)
    leaveOpen.mutate({ id, question: number, sure })
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    send(false)
  }

  const setting = answer.variables?.answer.skipped
  const pending = answer.isPending || leaveOpen.isPending
  /** Until a file is in, or off, it isn't settled what would be sent. */
  const [filing, setFiling] = useState(false)
  const busy = pending || leaving || filing
  // The next question has to be thought of, or the trial written up. Otherwise it only takes a moment.
  const wait = again
    ? !opened && !others && (view.trial || view.back === 'covered')
    : !view.trial || number < TRIAL_QUESTIONS || (last && !setting)
  if (pending && wait) {
    if (answer.isPending && setting) return <Waiting aside={asked.question} />
    // What went, whatever this page or another has put in the box since.
    const sent = answer.isPending ? answer.variables.answer : undefined
    const sending = sent && [sent.choice, sent.text].filter(Boolean).join('\n')
    // That very one: a try still waiting its turn has had no word yet.
    return <Waiting last={last} sending={sending} saved={answer.isPending && stored === answer.variables} />
  }

  return (
    <Screen
      title={asked.question}
      hint={asked.why}
      action={exit}
      above={
        <>
          {again ? (
            <Again asked={asked} opened={opened} others={others} busy={busy} goBack={goBack} />
          ) : (
            <div className="flex flex-col">
              {view.trial ? (
                <TrialProgress number={number} />
              ) : (
                <Progress {...view.progress} changes={view.kind === 'changes'} />
              )}
              {others > 0 && (
                <Button variant="link" className="self-end" onClick={showList}>
                  Set aside ({others})
                </Button>
              )}
            </div>
          )}
          <Stranded typed={typed} />
          {!opened && view.recap.length > 0 && !again && (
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
      <ErrorNote
        message={
          answer.error &&
          (setting
            ? `That didn’t go through. What you typed is still here. ${why(answer.error)}`
            : `That didn’t send. Your answer is still here. ${why(answer.error)}`)
        }
      />
      <ErrorNote message={why(leaveOpen.error) ?? problem} />
      <form noValidate className="flex flex-col gap-4.5" onSubmit={submit}>
        {asked.choices.length > 0 && (
          <div role="group" aria-label="Likely answers" className="flex flex-col gap-2.5">
            {asked.choices.map((option) => (
              <button
                key={option}
                type="button"
                disabled={busy}
                aria-pressed={choice === option}
                onClick={() => typed.set(asked, { choice: choice === option ? '' : option })}
                className="min-h-14 cursor-pointer rounded-control border-2 border-input px-4.5 py-3 text-left text-[17px] font-semibold break-words outline-none focus-visible:ring-3 focus-visible:ring-ring aria-pressed:border-ring aria-pressed:bg-track/60"
              >
                {option}
              </button>
            ))}
          </div>
        )}
        <label className="flex flex-col gap-2">
          <span className="text-base font-bold">{asked.choices.length ? 'Or say it your own way' : 'Your answer'}</span>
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
        <Button type="submit" disabled={busy}>
          {pending
            ? 'One moment…'
            : answer.isError && !setting
              ? 'Try again'
              : again
                ? 'Send answer'
                : last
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
    <section className="rounded-control bg-track/40 px-4.5 py-3.5 leading-6">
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

function Files({
  id,
  view,
  asked,
  busy,
  setFiling,
}: {
  id: string
  view: Question
  asked: Asked
  busy: boolean
  setFiling: (now: boolean) => void
}) {
  const step = useStep(id)
  const attach = useMutation(trpc.client.attach.mutationOptions(step))
  const changes = view.kind === 'changes'
  const remove = useMutation(trpc.client.removeFile.mutationOptions(step))
  const [problem, setProblem] = useState<string | null>(null)

  const onSettled = () => setFiling(false)

  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0]
    event.target.value = ''
    if (!picked) return
    setProblem(null)
    setFiling(true)
    const read = await readPicked(picked)
    if ('file' in read) return attach.mutate({ id, question: asked.number, file: read.file }, { onSettled })
    setFiling(false)
    setProblem(read.problem)
  }

  return (
    <div className="flex flex-col gap-2">
      {asked.files.map((file) => (
        <div key={file.id} className="flex flex-wrap items-center justify-between gap-x-4">
          <span className="min-w-0 break-words">{file.name}</span>
          <Button
            type="button"
            variant="link"
            aria-label={`Remove ${file.name}`}
            disabled={busy}
            onClick={() => {
              setFiling(true)
              remove.mutate({ id, question: asked.number, fileId: file.id }, { onSettled })
            }}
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
          disabled={busy}
          onChange={(event) => void pick(event)}
        />
      </label>
      <ErrorNote message={problem ?? why(attach.error) ?? why(remove.error)} />
    </div>
  )
}

/** Ends it. Whatever is still set aside goes on record as open. */
function Finish({
  id,
  view,
  children = 'Finish the interview',
  ...button
}: { id: string; view: Question } & Pick<
  ComponentProps<typeof Button>,
  'variant' | 'className' | 'autoFocus' | 'children'
>) {
  const finish = useMutation(trpc.client.finish.mutationOptions(useStep(id)))
  return (
    <>
      <ErrorNote message={why(finish.error)} />
      <Button {...button} disabled={finish.isPending} onClick={() => finish.mutate({ id, setAside: waiting(view) })}>
        {finish.isPending ? 'One moment…' : children}
      </Button>
    </>
  )
}

/** Finishing without going back to what they set aside. */
function LeaveOpen({ id, view }: { id: string; view: Question }) {
  const n = waiting(view).length
  return (
    <>
      <Finish id={id} view={view} variant="link" className="text-destructive">
        {n === 1 ? 'Leave it open and finish' : 'Leave them open and finish'}
      </Finish>
      <p className="text-center text-sm leading-5 text-muted-foreground">
        Anything you typed or attached for {n === 1 ? 'it' : 'them'} is deleted, not sent.
      </p>
    </>
  )
}

/** Two presses, because it can't be undone. */
function FinishEarly({ id, view, goThrough }: { id: string; view: Question; goThrough: () => void }) {
  const { trial, ownerName, back } = view
  const [asked, setAsked] = useState(false)
  const n = waiting(view).length
  const keepGoing = (
    <Button variant="link" onClick={() => setAsked(false)}>
      Keep going
    </Button>
  )

  return (
    <div className="mt-4 flex flex-col items-center gap-2 text-center">
      {asked && n > 0 ? (
        <>
          <p className="leading-6">
            End the interview? {howMany(n)} you set aside {n === 1 ? 'is' : 'are'} still waiting.
          </p>
          {!back && (
            <Button variant="outline" autoFocus onClick={goThrough}>
              {n === 1 ? 'Go back to it first' : 'Go through them first'}
            </Button>
          )}
          <LeaveOpen id={id} view={view} />
          {keepGoing}
        </>
      ) : asked ? (
        <>
          <p className="leading-6">
            {trial
              ? 'Stop here? There are no more questions after this. You’ll see what we heard.'
              : `End the interview? There are no more questions after this. You’ll check what we wrote before ${ownerName} does.`}
          </p>
          <span className="flex gap-4">
            <Finish id={id} view={view} variant="link" className="text-destructive" autoFocus>
              Yes, I’m done
            </Finish>
            {keepGoing}
          </span>
        </>
      ) : (
        <Button variant="link" className="font-semibold text-muted-foreground" onClick={() => setAsked(true)}>
          I’m done with the interview
        </Button>
      )}
    </div>
  )
}
