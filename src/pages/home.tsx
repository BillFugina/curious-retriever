import { useQuery } from '@tanstack/react-query'
import { Navigate } from 'react-router'
import { LoadProblem } from '@/components/load-problem'
import { Screen } from '@/components/screen'
import { trpc } from '@/lib/trpc'
import { ClientProjects } from '@/pages/client/projects'
import { Projects } from '@/pages/owner/projects'
import { Landing } from '@/pages/landing'

export function Home() {
  const me = useQuery(trpc.me.queryOptions())

  if (me.isPending) return <Screen place={null} title="One moment…" />
  if (me.isError) return <LoadProblem error={me.error} retry={() => me.refetch()} />
  if (!me.data) return <Landing />
  if (me.data.role !== 'owner') return <ClientProjects />
  if (!me.data.twoFactorEnabled) return <Navigate to="/owner/two-factor" replace />
  return <Projects />
}
