import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { LoadProblem } from '@/components/load-problem'
import { Screen } from '@/components/screen'
import { SignOut } from '@/components/sign-out'
import { Button } from '@/components/ui/button'
import { invitationStatus } from '@/lib/project-status'
import { trpc } from '@/lib/trpc'

export function Projects() {
  const list = useQuery(trpc.owner.projects.queryOptions())

  if (list.isPending) return <Screen title="One moment…" />
  if (list.isError) return <LoadProblem error={list.error} retry={() => list.refetch()} />

  return (
    <Screen
      title="Your projects"
      hint={list.data.length ? null : 'No projects yet. Start one with your client’s name and email address.'}
      action={<SignOut />}
    >
      {list.data.length > 0 && (
        <ul className="flex flex-col gap-2.5">
          {list.data.map((item) => (
            <li key={item.id}>
              <Link
                to={`/projects/${item.id}`}
                className="flex min-h-14 flex-col gap-1 rounded-control border-2 border-input px-4 py-3 break-words outline-none focus-visible:ring-3 focus-visible:ring-ring"
              >
                <span className="text-[17px] leading-6 font-semibold">{item.name}</span>
                <span className="text-sm leading-5 text-muted-foreground">
                  {item.clientName} · {invitationStatus(item)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Button asChild>
        <Link to="/projects/new">New project</Link>
      </Button>
    </Screen>
  )
}
