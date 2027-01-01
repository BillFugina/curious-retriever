import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import retriever from '@/assets/retriever.svg'
import { Screen } from '@/components/screen'
import { Sheet } from '@/components/sheet'
import { Button } from '@/components/ui/button'
import { trpc } from '@/lib/trpc'
import { EXAMPLE_PARTS } from '@/pages/example-data'
import { EmailLinkForm } from '@/pages/sign-in'
import { TRIAL_MINUTES, TRIAL_QUESTIONS } from '../../server/trial-limits'

/** A few lines of the sample document, so a stranger sees what comes back. */
function Sample() {
  const wanted = EXAMPLE_PARTS.requirements.filter((l, i) => i < 2 || l.label === 'Should have')
  return (
    <Sheet className="gap-3">
      <div>
        <p className="text-[13px] leading-5 font-extrabold text-link uppercase">What you get back</p>
        <h2 className="text-xl leading-[26px] font-bold">Rosa’s bakery orders</h2>
      </div>
      <div>
        <h3 className="font-bold">The problem</h3>
        <p className="text-sm leading-5">{EXAMPLE_PARTS.problem[1]!.text}</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <h3 className="font-bold">What the app must do</h3>
        {wanted.map((line) => (
          <p key={line.text} className="text-sm leading-5">
            <span className="mr-2 text-[13px] font-extrabold text-link uppercase">{line.label.split(' ')[0]}</span>
            {line.text}
          </p>
        ))}
      </div>
    </Sheet>
  )
}

/** The front page: a stranger can try it or see an example, and an invited client can sign in. */
export function Landing() {
  const trial = useQuery(trpc.trial.status.queryOptions())
  const open = trial.data?.open

  return (
    <Screen
      place="landing"
      wide
      action={
        <Button variant="link" asChild>
          <a href="#invited">Continue interview</a>
        </Button>
      }
    >
      {/* A phone reads it top down. A laptop has the words on the left and the dog over the sample on the right. */}
      <div className="flex flex-col gap-5 lg:mt-6 lg:flex-row lg:items-start lg:gap-14">
        <div className="contents lg:flex lg:w-[480px] lg:shrink-0 lg:flex-col lg:gap-6">
          <div className="order-2 flex flex-col gap-3 text-center lg:text-left">
            <h1 className="text-4xl leading-10 font-extrabold tracking-[-0.025em] text-balance lg:text-[52px] lg:leading-[56px]">
              Get your software idea written down
            </h1>
            <p className="text-lg leading-7 text-muted-foreground">
              An AI agent asks you one question at a time, then writes up what you need built.
              {open &&
                ` A free try is about ${TRIAL_QUESTIONS} questions and takes under ${TRIAL_MINUTES} minutes. You’ll need an email address.`}
            </p>
          </div>
          <div className="order-2 flex flex-col items-center gap-2.5 lg:max-w-[380px]">
            {open && (
              <Button asChild>
                <Link to="/try">Try it with your own idea</Link>
              </Button>
            )}
            <Button variant="link" asChild>
              <Link to="/example">See an example</Link>
            </Button>
            {open === false && <p className="text-sm text-muted-foreground">Trials are closed right now.</p>}
          </div>
          <section
            id="invited"
            tabIndex={-1}
            className="order-4 mt-3 flex scroll-mt-4 flex-col gap-3 border-t-2 border-line pt-5 lg:mt-0 lg:max-w-[380px]"
          >
            <div className="flex flex-col gap-1">
              <h2 className="text-xl font-bold">Already invited?</h2>
              <p className="text-sm leading-5 text-muted-foreground">
                We’ll email you a link to continue your interview, or a try.
              </p>
            </div>
            <EmailLinkForm button="Email me a link" variant="outline" />
          </section>
        </div>
        <div className="contents lg:flex lg:min-w-0 lg:flex-1 lg:flex-col lg:gap-3">
          <img src={retriever} alt="" width={224} height={228} className="order-1 mx-auto h-auto w-50 lg:w-90" />
          <div className="order-3">
            <Sample />
          </div>
        </div>
      </div>
    </Screen>
  )
}
