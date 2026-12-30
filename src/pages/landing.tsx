import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { trpc } from '@/lib/trpc'
import { EmailLinkForm } from '@/pages/sign-in'

/** The front page: a stranger can try it or see an example, and an invited client can sign in. */
export function Landing() {
  const trial = useQuery(trpc.trial.status.queryOptions())
  const open = trial.data?.open

  return (
    <Screen
      dog="large"
      title="Get your software idea written down"
      hint="An AI agent asks you one question at a time, then writes up what you need built."
    >
      <div className="mt-2 flex flex-col items-center gap-2.5">
        {open && (
          <Button asChild>
            <Link to="/try">Try it with your own idea</Link>
          </Button>
        )}
        <Button variant="link" asChild>
          <Link to="/example">See an example</Link>
        </Button>
      </div>
      <section className="mt-8 flex flex-col gap-3 border-t border-track pt-5">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-bold">Already invited?</h2>
          <p className="text-sm leading-5 text-muted-foreground">This also signs you back in to a try.</p>
        </div>
        <EmailLinkForm button="Email me a link" variant="outline" />
      </section>
    </Screen>
  )
}
