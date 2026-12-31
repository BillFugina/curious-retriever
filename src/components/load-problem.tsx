import { Link } from 'react-router'
import { Screen } from '@/components/screen'
import { signOut } from '@/components/sign-out'
import { Button } from '@/components/ui/button'
import { errorCode } from '@/lib/trpc'

/** Why a page couldn't load, and the one thing to do about it. */
export function LoadProblem({ error, retry }: { error: unknown; retry: () => void }) {
  const code = errorCode(error)
  if (code === 'UNAUTHORIZED') {
    return (
      <Screen
        place="signed out"
        title="Sign in again"
        hint="It’s been a while, so we need to check it’s you. Anything you saved is safe."
      >
        <Button onClick={() => signOut('/owner')}>Sign in</Button>
      </Screen>
    )
  }
  if (code === 'NOT_FOUND' || code === 'BAD_REQUEST') {
    return (
      <Screen place="not here" dog="small" title="That project isn’t here" hint="It may belong to another account.">
        <Button variant="link" className="self-start" asChild>
          <Link to="/">Go to your start page</Link>
        </Button>
      </Screen>
    )
  }
  return (
    <Screen place="problem" dog="small" title="We couldn’t load this page" hint="Anything you saved is safe.">
      <Button onClick={retry}>Try again</Button>
    </Screen>
  )
}
