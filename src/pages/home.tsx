import { useQuery } from '@tanstack/react-query'
import { Navigate } from 'react-router'
import { Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { authClient } from '@/lib/auth-client'
import { queryClient, trpc } from '@/lib/trpc'
import { SignIn } from '@/pages/sign-in'

const signOut = async () => {
  await authClient.signOut()
  queryClient.clear()
  window.location.assign('/')
}

export function Home() {
  const me = useQuery(trpc.me.queryOptions())

  if (me.isPending) return <Screen title="One moment…" />
  if (me.isError) {
    return (
      <Screen title="We couldn’t load this page" hint="Anything you saved is safe.">
        <Button onClick={() => me.refetch()}>Try again</Button>
      </Screen>
    )
  }
  if (!me.data) return <SignIn />
  if (me.data.role === 'owner' && !me.data.twoFactorEnabled) return <Navigate to="/owner/two-factor" replace />

  return (
    <Screen
      title={me.data.role === 'owner' ? 'You’re signed in as the owner' : 'You’re signed in'}
      hint={
        me.data.role === 'owner' ? 'Projects and invitations are the next step.' : 'Your interview isn’t ready yet.'
      }
    >
      <Button variant="link" className="self-start" onClick={signOut}>
        Sign out
      </Button>
    </Screen>
  )
}
