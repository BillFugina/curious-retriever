import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { LoadProblem } from '@/components/load-problem'
import { ErrorNote, Screen } from '@/components/screen'
import { SignOut } from '@/components/sign-out'
import { SummaryCards } from '@/components/summary-cards'
import { Button } from '@/components/ui/button'
import { trpc } from '@/lib/trpc'
import type { AppRouter } from '../../../server/router'

type View = inferRouterOutputs<AppRouter>['trial']['view']

const day = (date: Date) => date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

/** Where a trial ends: what we heard, and the way to ask for the full interview. */
export function TrialSummary({ id }: { id: string }) {
  const queries = useQueryClient()
  const onSuccess = (next: View) => queries.setQueryData(trpc.trial.view.queryKey({ id }), next)
  const found = useQuery({
    ...trpc.trial.view.queryOptions({ id }),
    refetchInterval: (query) => (query.state.data?.stage === 'writing' ? 5000 : false),
  })
  const write = useMutation(trpc.trial.write.mutationOptions({ onSuccess }))
  const request = useMutation(trpc.trial.request.mutationOptions({ onSuccess }))

  if (!found.data) {
    if (found.isError) return <LoadProblem error={found.error} retry={() => found.refetch()} />
    return <Screen place={null} title="One moment…" />
  }
  const view = found.data
  const { ownerName } = view

  if (view.stage === 'writing' || write.isPending) {
    return (
      <Screen place="writing" dog="small" title="Writing it up…" hint="This takes a moment.">
        <div role="status" className="h-4.5 animate-pulse rounded-sm bg-track motion-reduce:animate-none" />
      </Screen>
    )
  }
  if (view.stage === 'unwritten') {
    return (
      <Screen
        place={view.stage}
        dog="small"
        title="That’s all the questions"
        hint="Your answers are saved."
        action={<SignOut />}
      >
        <ErrorNote message={write.error?.message} />
        <Button onClick={() => write.mutate({ id })}>{write.isSuccess ? 'Try again' : 'Write up what we heard'}</Button>
      </Screen>
    )
  }
  if (view.stage !== 'ready') {
    return (
      <Screen place="nothing" title="Nothing to sum up" hint="You stopped before answering." action={<SignOut />} />
    )
  }

  const { summary, answers, status } = view
  return (
    <Screen
      place={view.stage}
      dog="small"
      title="What we heard"
      hint={`From your ${answers} ${answers === 1 ? 'answer' : 'answers'} about ${summary.title}.`}
      action={<SignOut />}
    >
      <SummaryCards summary={summary} />
      <p className="text-sm leading-5 text-muted-foreground">
        A full interview would also cover how you do it today, what gets recorded, privacy, other tools and rollout.
      </p>
      <ErrorNote message={request.error?.message} />
      {status === 'open' ? (
        <>
          <Button disabled={request.isPending} onClick={() => request.mutate({ id })}>
            {request.isPending ? 'Asking…' : `Ask ${ownerName} for an invitation`}
          </Button>
          <p className="text-sm leading-5 text-muted-foreground">
            {ownerName === 'the owner' ? 'The owner' : ownerName} gets this summary and your email address. It’s kept
            until {day(view.deletedOn)}.
          </p>
        </>
      ) : (
        <p role="status" className="leading-6 font-bold">
          {status === 'declined' ? `${ownerName} isn’t taking this one on.` : `Asked. ${ownerName} will email you.`}
        </p>
      )}
    </Screen>
  )
}
