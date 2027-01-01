import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { LoadProblem } from '@/components/load-problem'
import { Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { ago } from '@/lib/ago'
import { useKeepCurrent } from '@/lib/owner-refresh'
import { invitationStatus, projectLabels } from '@/lib/project-status'
import { isRefusal, trpc } from '@/lib/trpc'
import { useWide } from '@/lib/use-wide'
import { ExistingApp } from '@/pages/owner/existing-app'
import { Overview, statusOf, TopicDetail, type Interview, type Topic } from '@/pages/owner/overview'
import { Setup } from '@/pages/owner/setup'
import { Transcript } from '@/pages/owner/transcript'
import type { ProjectKind } from '../../../server/app-summary'

const TABS = { interview: 'Interview', transcript: 'Transcript', setup: 'Setup', app: 'The app' } as const
type Tab = keyof typeof TABS

/** Changes to an app have nothing to follow until someone is invited. */
function tabsFor(kind: ProjectKind, following: boolean): readonly Tab[] {
  if (kind !== 'changes') return ['interview', 'transcript', 'setup']
  return following ? ['app', 'interview', 'transcript', 'setup'] : ['app', 'setup']
}

const COLUMNS: Record<number, string> = { 2: 'grid-cols-2', 3: 'grid-cols-3', 4: 'grid-cols-4' }

function Tabs({ tabs, on }: { tabs: readonly Tab[]; on: Tab }) {
  return (
    <nav aria-label="Project" className={`grid max-w-[440px] border-b border-line ${COLUMNS[tabs.length]}`}>
      {tabs.map((tab) => (
        <Link
          key={tab}
          to={{ search: `?tab=${tab}` }}
          replace
          aria-current={tab === on ? 'page' : undefined}
          className={`flex min-h-11 items-center justify-center border-b-3 ${
            tab === on ? 'border-ring font-extrabold' : 'border-transparent font-semibold text-muted-foreground'
          }`}
        >
          {TABS[tab]}
        </Link>
      ))}
    </nav>
  )
}

function answeredLine(interview: Interview) {
  if (!interview.lastAnsweredAt) return 'started, no answers yet'
  return `last answered ${ago(interview.lastAnsweredAt)}`
}

/** One topic on a phone. */
function TopicScreen({
  id,
  topic,
  interview,
  project,
  action,
}: {
  id: string
  topic: Topic
  interview: Interview
  project: string
  action: ReactNode
}) {
  return (
    <Screen
      place={`topic ${topic.ref}`}
      title={topic.title}
      hint={[topic.yours && 'You asked for this topic', statusOf(topic, interview)].filter(Boolean).join(' · ')}
      action={action}
      above={
        <Button variant="link" className="self-start" asChild>
          <Link to={{ search: '?tab=interview' }}>‹ {project}</Link>
        </Button>
      }
    >
      <TopicDetail id={id} topic={topic} />
    </Screen>
  )
}

export function Project() {
  const { id = '' } = useParams()
  const [search] = useSearchParams()
  const wide = useWide()
  const detail = useQuery(trpc.owner.project.queryOptions({ id }))
  const interview = useQuery(trpc.owner.interview.queryOptions({ id }))
  /** There is something to follow once the client is invited. */
  const following = Boolean(detail.data?.project.invitedAt) || (interview.data?.stage ?? 'none') !== 'none'
  const written = useQuery({ ...trpc.owner.document.queryOptions({ id }), enabled: following })
  // Signed off, nothing more comes from the client. A refusal means there is nothing to ask for.
  const done = Boolean(written.data?.current?.signedOffAt)
  const refused = [detail, interview].some((q) => q.isError && isRefusal(q.error))
  useKeepCurrent(id, following && !done && !refused)
  /** The tab the page opened on, so it doesn't change under someone when the interview starts. */
  const [opened, setOpened] = useState<{ id: string; tab: Tab }>()

  if (detail.isPending || interview.isPending) return <Screen place={null} title="One moment…" />
  // A look in the background that fails leaves the page as it was, words being typed included.
  if (detail.isError && (!detail.data || isRefusal(detail.error))) {
    return <LoadProblem error={detail.error} retry={() => detail.refetch()} />
  }
  if (interview.isError && (!interview.data || isRefusal(interview.error))) {
    return <LoadProblem error={interview.error} retry={() => interview.refetch()} />
  }

  const { project } = detail.data
  const { name, clientName, clientEmail } = project
  const { stage } = interview.data
  const asked = search.get('tab')
  const tabs = tabsFor(project.kind ?? 'new', following)
  // Before the start there is nothing to follow yet, only things to set up.
  const before: Tab = project.kind === 'changes' ? 'app' : 'setup'
  const usual: Tab = opened?.id === id ? opened.tab : stage === 'none' ? before : 'interview'
  if (opened?.id !== id) setOpened({ id, tab: usual })
  const tab: Tab = tabs.find((t) => t === asked) ?? usual
  const title = projectLabels(project)[0]!
  const allProjects = (
    <Button variant="link" asChild>
      <Link to="/">All projects</Link>
    </Button>
  )

  const topic = interview.data.topics.find((t) => t.ref === search.get('topic'))
  // A phone gives a topic its own screen. A laptop shows it beside the rest.
  if (tab === 'interview' && topic && !wide) {
    return <TopicScreen id={id} topic={topic} interview={interview.data} project={title} action={allProjects} />
  }

  // The title already shows the first label, so the line under it doesn't say it again.
  const who = name ? [clientName || clientEmail] : []
  const { answered, sessions } = interview.data
  const about =
    tab === 'setup' || tab === 'app'
      ? invitationStatus(project)
      : tab === 'transcript' && answered
        ? `${answered} ${answered === 1 ? 'answer' : 'answers'} over ${sessions} ${sessions === 1 ? 'session' : 'sessions'}`
        : stage === 'none'
          ? invitationStatus(project)
          : stage === 'finished'
            ? 'the interview is over'
            : answeredLine(interview.data)
  const line = [...who, about].join(' · ')

  return (
    <Screen
      place={`tab ${tab}`}
      title={title}
      hint={line.charAt(0).toUpperCase() + line.slice(1)}
      action={allProjects}
      wide
    >
      <Tabs tabs={tabs} on={tab} />
      {tab === 'app' && (
        <div className="flex w-full max-w-[600px] flex-col gap-4.5">
          <ExistingApp id={id} who={clientName || 'your client'} />
        </div>
      )}
      {tab === 'interview' && (
        <Overview id={id} interview={interview.data} who={clientName || 'your client'} wide={wide} selected={topic} />
      )}
      {tab === 'transcript' && <Transcript id={id} />}
      {tab === 'setup' && (
        <div className="flex w-full max-w-[600px] flex-col gap-4.5">
          <Setup detail={detail.data} answered={interview.data.answered} />
        </div>
      )}
    </Screen>
  )
}
