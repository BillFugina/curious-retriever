import { Button } from '@/components/ui/button'
import { authClient } from '@/lib/auth-client'
import { queryClient } from '@/lib/trpc'
import { forgetAll } from '@/lib/unsent'

export const signOut = async (then = '/') => {
  await authClient.signOut()
  forgetAll()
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
