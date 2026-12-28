import { Button } from '@/components/ui/button'
import { authClient } from '@/lib/auth-client'
import { queryClient } from '@/lib/trpc'

export const signOut = async (then = '/') => {
  await authClient.signOut()
  queryClient.clear()
  window.location.assign(then)
}

export function SignOut() {
  return (
    <Button variant="link" onClick={() => signOut()}>
      Sign out
    </Button>
  )
}
