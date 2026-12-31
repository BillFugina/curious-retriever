import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { LoadProblem } from '@/components/load-problem'
import { ErrorNote, Screen } from '@/components/screen'
import { SummaryCards } from '@/components/summary-cards'
import { Button } from '@/components/ui/button'
import { dayAgo } from '@/lib/ago'
import { trpc } from '@/lib/trpc'

/** One person asking to be invited: what they said, and the owner's yes or no. */
export function Request() {
  const { id = '' } = useParams()
  const queries = useQueryClient()
  const navigate = useNavigate()
  const found = useQuery(trpc.owner.trialRequest.queryOptions({ id }))
  const [reading, setReading] = useState(false)
  const [declining, setDeclining] = useState(false)
  const decide = useMutation(
    trpc.owner.decideTrial.mutationOptions({
      onSuccess: async ({ approved }) => {
        await Promise.all([
          queries.invalidateQueries(trpc.owner.trials.queryFilter()),
          queries.invalidateQueries(trpc.owner.projects.queryFilter()),
        ])
        if (approved) return navigate(`/projects/${id}`)
        await queries.invalidateQueries(trpc.owner.trialRequest.queryFilter({ id }))
      },
    }),
  )

  const all = (
    <Button variant="link" asChild>
      <Link to="/">All projects</Link>
    </Button>
  )
  if (!found.data) {
    if (found.isError) return <LoadProblem error={found.error} retry={() => found.refetch()} />
    return <Screen place={null} title="One moment…" />
  }
  const { email, summary, status, requestedAt, exchanges, deletedOn } = found.data
  const count = `${exchanges.length} ${exchanges.length === 1 ? 'answer' : 'answers'}`

  return (
    <Screen
      place="request"
      title={summary.title}
      hint={[email, requestedAt && `asked ${dayAgo(requestedAt)}`, count].filter(Boolean).join(' · ')}
      action={all}
    >
      <p className="text-sm text-muted-foreground">The summary, as they saw it:</p>
      <SummaryCards summary={summary} />
      <Button variant="link" className="self-start" aria-expanded={reading} onClick={() => setReading(!reading)}>
        {reading ? 'Hide their answers' : 'Read their answers'}
      </Button>
      {reading &&
        exchanges.map((e, i) => (
          <article key={i} className="flex flex-col gap-1.5">
            <h2 className="leading-6 font-bold break-words">{e.question}</h2>
            <p className="rounded-control bg-note px-3.5 py-2.5 leading-6 break-words whitespace-pre-wrap">
              {e.answer}
            </p>
          </article>
        ))}
      <ErrorNote message={decide.error?.message} />
      {status === 'declined' ? (
        <p role="status" className="leading-6 font-bold">
          Declined. Their trial is deleted on{' '}
          {deletedOn.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}.
        </p>
      ) : (
        <>
          <p className="text-sm leading-5 text-muted-foreground">
            Inviting makes this a project and emails them. They carry on where they stopped.
          </p>
          <Button disabled={decide.isPending} onClick={() => decide.mutate({ id, approve: true })}>
            {decide.isPending && decide.variables.approve ? 'Inviting…' : 'Invite them'}
          </Button>
          {declining ? (
            <div className="flex flex-col items-center gap-2 text-center">
              <p className="leading-6">Decline? They get a short, polite email.</p>
              <span className="flex gap-4">
                <Button
                  variant="link"
                  className="text-destructive"
                  autoFocus
                  disabled={decide.isPending}
                  onClick={() => decide.mutate({ id, approve: false })}
                >
                  Yes, decline
                </Button>
                <Button variant="link" onClick={() => setDeclining(false)}>
                  Not now
                </Button>
              </span>
            </div>
          ) : (
            <Button variant="link" onClick={() => setDeclining(true)}>
              Decline
            </Button>
          )}
        </>
      )}
    </Screen>
  )
}
