import { useQuery } from '@tanstack/react-query'
import { Navigate, useParams } from 'react-router'
import { LoadProblem } from '@/components/load-problem'
import { Screen } from '@/components/screen'
import { SignOut } from '@/components/sign-out'
import { trpc } from '@/lib/trpc'

/** The client's own space. The questions arrive in the next step. */
export function Interview() {
  const { id = '' } = useParams()
  const me = useQuery(trpc.me.queryOptions())
  const found = useQuery({ ...trpc.client.project.queryOptions({ id }), enabled: Boolean(me.data) })

  if (me.data === null) return <Navigate to="/" replace />
  if (me.isError) return <LoadProblem error={me.error} retry={() => me.refetch()} />
  if (found.isError) return <LoadProblem error={found.error} retry={() => found.refetch()} />
  if (!found.data) return <Screen title="One moment…" />

  const { clientName, name, ownerName } = found.data
  return (
    <Screen
      title={clientName ? `Hi ${clientName}` : 'Hi there'}
      hint={`This is your space for ${name || 'your software project'}. The questions aren’t ready yet.`}
      action={<SignOut />}
    >
      <p className="leading-6">
        There’s nothing for you to do yet. Come back later, or ask {ownerName} when they’ll open. {ownerName} will be
        able to read what you write here.
      </p>
    </Screen>
  )
}
