import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Navigate, useParams } from 'react-router'
import { LoadProblem } from '@/components/load-problem'
import { ErrorNote, Screen } from '@/components/screen'
import { SignOut } from '@/components/sign-out'
import { Button } from '@/components/ui/button'
import { newer } from '@/lib/steps'
import { api, trpc } from '@/lib/trpc'
import { Finish, LeaveOpen, waiting } from '@/pages/client/interview-finish'
import { about, hello, Intro } from '@/pages/client/interview-opening'
import { Asking } from '@/pages/client/interview-question'
import { at, isOutOfDate, problemWith, useOutOfDate, useStep } from '@/pages/client/interview-step'
import { Waiting } from '@/pages/client/interview-waiting'
import { Review } from '@/pages/client/review'
import { howMany, SetAsideList, useTyped, type Question, type TypedWords, type View } from '@/pages/client/set-aside'
import { TrialSummary } from '@/pages/client/trial-summary'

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
    return <Screen place={null} title="One moment…" />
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
  const outOfDate = useOutOfDate(id)
  const start = useMutation({
    ...step,
    mutationFn: async () => {
      // Typed before the page noticed the break: with it kept, the same question comes back. If the page is out of
      // date, this still shows them where things stand, and any words with nowhere to go.
      await typed.save().catch((error) => {
        if (!isOutOfDate(error)) throw error
      })
      return api.client.start.mutate({ id })
    },
  })
  const finish = useMutation({ ...step, mutationFn: () => api.client.finish.mutate(at(id)) })
  /** The way in, or back in. */
  const begin = (label: string) => (
    <>
      <ErrorNote message={outOfDate ?? problemWith(start.error)} />
      <Button onClick={() => start.mutate()}>{start.isError ? 'Try again' : label}</Button>
    </>
  )

  if (start.isPending) return <Waiting next="question" />

  switch (view.stage) {
    case 'question':
      return <Questions id={id} view={view} typed={typed} />
    case 'finished':
      if (view.trial) return <TrialSummary id={id} />
      return <Review key={view.round} id={id} closing={view.closing} typing={setTyping} />
    case 'unavailable':
      return (
        <Screen
          place={view.stage}
          title={hello(view)}
          hint={`This is your space for ${about(view)}. The questions aren’t ready yet.`}
          action={<SignOut />}
        >
          <p className="leading-6">
            There’s nothing for you to do yet. Come back later, or ask {view.ownerName} when they’ll open.
          </p>
        </Screen>
      )
    case 'budget':
      return view.trial ? (
        <Screen
          place={view.stage}
          title="That’s as far as this try goes"
          hint="Your answers are saved."
          action={<SignOut />}
        >
          <ErrorNote message={outOfDate ?? problemWith(finish.error)} />
          <Button disabled={finish.isPending} onClick={() => finish.mutate()}>
            {finish.isPending ? 'Writing it up…' : 'See what we heard'}
          </Button>
        </Screen>
      ) : (
        <Screen place={view.stage} title="Let’s pause here" hint="Your answers are saved." action={<SignOut />}>
          <p className="leading-6">
            Please tell {view.ownerName} that the interview has paused. They can take it from here.
          </p>
        </Screen>
      )
    case 'intro':
      return <Intro view={view}>{begin('Start')}</Intro>
    case 'paused': {
      const again = view.round > 1
      return (
        <Screen
          place={view.stage}
          title={again ? 'A few more questions' : 'Your answers are saved'}
          hint={
            again
              ? `${view.ownerName} would like to hear what’s new about ${about(view)}.`
              : 'Come back whenever you like. We’ll pick up where you left off.'
          }
          action={<SignOut />}
        >
          {begin('Continue')}
        </Screen>
      )
    }
  }
}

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
    // It has shown them already.
    onSuccess: undefined,
  })
  const pause = useMutation({
    ...step,
    mutationFn: async () => {
      await typed.save()
      return api.client.pause.mutate(at(id))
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
  const outOfDate = useOutOfDate(id)
  const unkept = keep.variables === view.number && typed.unsaved && problemWith(keep.error)
  const problem =
    outOfDate ??
    problemWith(pause.error) ??
    (unkept ? `What you typed isn’t saved yet, but it’s still here. ${unkept}` : undefined)

  // They asked to stop, so going through these is up to them.
  if (back === 'stopped' && !finishing) {
    const n = waiting(view).length
    return (
      <Screen
        place="before finishing"
        title="Before you finish"
        hint={`You set aside ${howMany(n)} to come back to.`}
        action={exit}
      >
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
        place="nothing aside"
        title="That’s everything you set aside"
        hint="Ready to finish? There are no more questions after this."
        action={exit}
      >
        <ErrorNote message={problem} />
        <Finish id={id} />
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
