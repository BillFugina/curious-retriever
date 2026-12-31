import { useQuery } from '@tanstack/react-query'
import { Link, Navigate } from 'react-router'
import { LoadProblem } from '@/components/load-problem'
import { Screen } from '@/components/screen'
import { SignOut } from '@/components/sign-out'
import { trpc } from '@/lib/trpc'

/** A client with one project goes straight to it. */
export function ClientProjects() {
  const list = useQuery(trpc.client.projects.queryOptions())

  if (list.isPending) return <Screen place={null} title="One moment…" />
  if (list.isError) return <LoadProblem error={list.error} retry={() => list.refetch()} />
  if (list.data.length === 1) return <Navigate to={`/interview/${list.data[0]!.id}`} replace />

  return (
    <Screen
      place="interviews"
      dog={list.data.length ? undefined : 'small'}
      title={list.data.length ? 'Your interviews' : 'You’re signed in'}
      hint={list.data.length ? null : 'There’s no interview for you to open right now.'}
      action={<SignOut />}
    >
      <ul className="flex flex-col gap-2.5">
        {list.data.map((item) => (
          <li key={item.id}>
            <Link
              to={`/interview/${item.id}`}
              className="flex min-h-14 flex-col gap-1 rounded-control border-[1.5px] border-line bg-paper px-4 py-3 break-words"
            >
              <span className="text-[17px] leading-6 font-semibold">
                {item.name || (item.kind === 'changes' ? 'Your app' : 'Your software project')}
              </span>
              <span className="text-sm leading-5 text-muted-foreground">From {item.ownerName}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Screen>
  )
}
