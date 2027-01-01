import { useQuery } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { Link } from 'react-router'
import { PublicTrial, TrialRequests } from '@/pages/owner/trials'
import { LoadProblem } from '@/components/load-problem'
import { Screen } from '@/components/screen'
import { SignOut } from '@/components/sign-out'
import { Button } from '@/components/ui/button'
import { projectLabels, standingOf, type Chip, type Standing } from '@/lib/project-status'
import { trpc } from '@/lib/trpc'
import type { AppRouter } from '../../../server/router'

type Listed = inferRouterOutputs<AppRouter>['owner']['projects'][number]

const TURN = {
  owner: 'bg-ring text-white',
  client: 'bg-tint text-link',
  nobody: 'bg-idle text-muted-foreground',
} satisfies Record<Chip['turn'], string>

/** The words beside it say the same, so it is only for looking at. */
function Bar({ done, open, total }: { done: number; open: number; total: number }) {
  const width = (some: number) => ({ width: `${(some / total) * 100}%` })
  return (
    <span aria-hidden="true" className="flex h-2 w-27.5 shrink-0 overflow-hidden rounded-full bg-track lg:w-full">
      <span className="bg-ring" style={width(done)} />
      <span className="bg-tan" style={width(open)} />
    </span>
  )
}

function Progress({ text, bar }: NonNullable<Standing['progress']>) {
  return (
    <span className="flex items-center gap-3 lg:flex-col lg:items-start lg:gap-1.5">
      {bar && <Bar {...bar} />}
      <span className="min-w-0 text-sm leading-5 text-muted-foreground">{text}</span>
    </span>
  )
}

/** One project, and where it stands. In three columns on a laptop, so a long list can be read down. */
function ProjectCard({ project }: { project: Listed }) {
  const [title, client] = projectLabels(project)
  const { chips, activity, progress } = standingOf(project)
  const line = [client, activity].filter(Boolean).join(' · ')
  return (
    <Link
      to={`/projects/${project.id}`}
      className="flex min-h-14 flex-col gap-2 rounded-control border-[1.5px] border-line bg-paper px-4 py-3 break-words lg:grid lg:grid-cols-[minmax(0,1fr)_240px_220px] lg:items-center lg:gap-6"
    >
      <span className="flex min-w-0 flex-col gap-1">
        <span className="text-[17px] leading-6 font-semibold">{title}</span>
        {line && <span className="text-sm leading-5 text-muted-foreground">{line}</span>}
      </span>
      <span className="flex flex-wrap gap-2">
        {chips.map(({ text, turn }) => (
          <span key={text} className={`rounded-full px-3 py-1 text-[13px] leading-4.5 font-extrabold ${TURN[turn]}`}>
            {text}
          </span>
        ))}
      </span>
      {progress && <Progress {...progress} />}
    </Link>
  )
}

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
          {list.data.map((project) => (
            <li key={project.id}>
              <ProjectCard project={project} />
            </li>
          ))}
        </ul>
      )}
      <PublicTrial />
      <Button variant="link" className="lg:self-start" asChild>
        <Link to="/agent">Your agent</Link>
      </Button>
    </Screen>
  )
}
