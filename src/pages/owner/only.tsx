import { useQuery } from '@tanstack/react-query'
import { Navigate, Outlet } from 'react-router'
import { LoadProblem } from '@/components/load-problem'
import { Screen } from '@/components/screen'
import { trpc } from '@/lib/trpc'

/** Keeps the owner's screens to the owner. The server checks every request again. */
export function OwnerOnly() {
  const me = useQuery(trpc.me.queryOptions())

  if (me.isPending) return <Screen place={null} title="One moment…" />
  if (me.isError) return <LoadProblem error={me.error} retry={() => me.refetch()} />
  if (!me.data) return <Navigate to="/owner" replace />
  if (me.data.role !== 'owner') return <Navigate to="/" replace />
  if (!me.data.twoFactorEnabled) return <Navigate to="/owner/two-factor" replace />
  return <Outlet />
}
