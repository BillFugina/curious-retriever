import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { PublicTrial, TrialRequests } from '@/pages/owner/trials'
import { LoadProblem } from '@/components/load-problem'
import { Screen } from '@/components/screen'
import { SignOut } from '@/components/sign-out'
import { Button } from '@/components/ui/button'
import { invitationStatus, projectLabels } from '@/lib/project-status'
import { trpc } from '@/lib/trpc'

export function Projects() {
  const list = useQuery(trpc.owner.projects.queryOptions())

  if (list.isPending) return <Screen place={null} title="One moment…" />
  if (list.isError) return <LoadProblem error={list.error} retry={() => list.refetch()} />

  return (
    <Screen
      place="projects"
      dog={list.data.length ? undefined : 'small'}
      title="Your projects"
      hint={list.data.length ? null : 'No projects yet. Start one with your client’s email address.'}
      action={<SignOut />}
      wide
      beside={
        <Button asChild>
          <Link to="/projects/new">New project</Link>
        </Button>
      }
    >
      <TrialRequests />
      {list.data.length > 0 && (
        <ul aria-label="Projects" className="flex flex-col gap-2.5">
          {list.data.map((item) => {
            const [title, detail] = projectLabels(item)
            return (
              <li key={item.id}>
                <Link
                  to={`/projects/${item.id}`}
                  className="flex min-h-14 flex-col gap-1 rounded-control border-[1.5px] border-line bg-paper px-4 py-3 break-words"
                >
                  <span className="text-[17px] leading-6 font-semibold">{title}</span>
                  <span className="text-sm leading-5 text-muted-foreground">
                    {[detail, invitationStatus(item)].filter(Boolean).join(' · ')}
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
      <PublicTrial />
      <Button variant="link" className="lg:self-start" asChild>
        <Link to="/agent">Your agent</Link>
      </Button>
    </Screen>
  )
}
