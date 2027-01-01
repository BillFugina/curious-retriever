import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { Link } from 'react-router'
import { ErrorNote } from '@/components/screen'
import { dayAgo } from '@/lib/ago'
import { trpc } from '@/lib/trpc'
import type { AppRouter } from '../../../server/router'

type Overview = inferRouterOutputs<AppRouter>['owner']['trials']

/** The public trial's part of "Your projects": who is asking, and the on/off switch. */

export function TrialRequests() {
  const found = useQuery(trpc.owner.trials.queryOptions())
  if (!found.data?.requests.length) return null
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="text-lg font-bold">Asking to be invited</h2>
      <ul className="flex flex-col gap-2.5">
        {found.data.requests.map((r) => (
          <li key={r.projectId}>
            <Link
              to={`/requests/${r.projectId}`}
              className="flex min-h-14 flex-col gap-1 rounded-control border-2 border-ring bg-tint px-4 py-3 break-words"
            >
              <span className="text-[17px] leading-6 font-semibold">{r.name || r.email}</span>
              <span className="text-sm leading-5 text-muted-foreground">
                {r.email}
                {r.requestedAt && ` · asked ${dayAgo(r.requestedAt)}`}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** What the switch means right now, which the limits and the key have a say in too. */
function trialNow({ open, ready, today, daily, spentUsd, monthlyUsd }: Overview) {
  if (!ready) return 'Nobody can try it until the model key is set.'
  if (!open) return 'Nobody new can try it.'
  if (spentUsd >= monthlyUsd) return 'This month’s money is used up, so nobody new can try it until next month.'
  if (today >= daily) return 'Today’s tries are used up, so nobody new can try it until later.'
  return 'Strangers can try it.'
}

const money = (usd: number) => `$${usd.toFixed(2).replace(/\.00$/, '')}`

export function PublicTrial() {
  const queries = useQueryClient()
  const found = useQuery(trpc.owner.trials.queryOptions())
  const set = useMutation(
    trpc.owner.setTrialsOpen.mutationOptions({
      onSuccess: (next) => queries.setQueryData(trpc.owner.trials.queryKey(), next),
    }),
  )

  if (found.isError) return <ErrorNote message={found.error.message} />
  if (!found.data) return null
  const { open, today, daily, spentUsd, monthlyUsd } = found.data
  const on = set.isPending ? set.variables.open : open

  return (
    <section className="mt-2 flex flex-col gap-2.5 rounded-control border-[1.5px] border-line bg-paper px-4 py-3.5">
      <h2 className="text-lg font-bold">Public trial is {open ? 'on' : 'off'}</h2>
      <label className="flex min-h-11 cursor-pointer items-start gap-3">
        <input
          type="checkbox"
          className="mt-0.5 size-6 shrink-0 accent-link"
          checked={on}
          disabled={set.isPending}
          onChange={(event) => set.mutate({ open: event.target.checked })}
        />
        <span className="flex flex-col gap-0.5">
          <span className="leading-6 font-bold">Let strangers try it</span>
          <span className="text-sm leading-5 text-muted-foreground">{trialNow(found.data)}</span>
        </span>
      </label>
      <p className="text-sm font-bold text-muted-foreground">
        This month: {money(spentUsd)} of {money(monthlyUsd)}. Last 24 hours: {today} of {daily} tries.
      </p>
      <ErrorNote message={set.error?.message} />
    </section>
  )
}
