import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useLocation } from 'react-router'
import { LoadProblem } from '@/components/load-problem'
import { ErrorNote, Field, Form, Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { authClient, errorWords } from '@/lib/auth-client'
import { trpc } from '@/lib/trpc'
import { TRIAL_DAYS, TRIAL_LINK_MINUTES, TRIAL_MINUTES, TRIAL_QUESTIONS } from '../../server/trial-limits'

const back = (
  <Button variant="link" asChild>
    <Link to="/">Back</Link>
  </Button>
)

/** Comes before the line on who can read the answers. The description is from billfugina.com. */
const madeBy = (
  <>
    Curious Retriever is made by{' '}
    <a href="https://www.billfugina.com" className="font-bold text-link underline-offset-4 hover:underline">
      Bill Fugina
    </a>
    , a software architect and developer.
  </>
)

/** /try asks for an address. The emailed link comes back here, with its token after "#". */
export function Try() {
  const token = useLocation().hash.slice(1)
  return token.length >= 20 ? <Start token={token} /> : <SignUp />
}

function SignUp() {
  const status = useQuery(trpc.trial.status.queryOptions())
  const send = useMutation(trpc.trial.signUp.mutationOptions())

  if (status.isPending) return <Screen place={null} title="One moment…" />
  if (status.isError) return <LoadProblem error={status.error} retry={() => status.refetch()} />
  const { open, full, ownerName } = status.data
  const result = send.data?.result ?? (!open ? 'closed' : full ? 'full' : null)

  if (result === 'closed' || result === 'full') {
    return (
      <Screen
        place={result}
        title={result === 'full' ? 'No more tries today' : 'Trials are closed right now'}
        hint={result === 'full' ? 'Come back tomorrow.' : 'You can still see an example of what it does.'}
        action={back}
      >
        <Button asChild>
          <Link to="/example">See an example</Link>
        </Button>
      </Screen>
    )
  }
  if (result === 'sent') {
    return (
      <Screen
        place={result}
        title="Check your email"
        hint={`A message is on its way to ${send.variables?.email}. A link to start works once and lasts ${TRIAL_LINK_MINUTES} minutes.`}
        action={back}
      >
        <p className="leading-6">
          Nothing there? If you’ve asked a few times today, use the newest one or try tomorrow.
        </p>
        <Button variant="link" onClick={() => send.reset()}>
          Use a different address
        </Button>
      </Screen>
    )
  }

  return (
    <Screen place="offer" title="Try it with your own idea" hint={madeBy} action={back}>
      <ul className="flex list-disc flex-col gap-2 pl-5 leading-6">
        <li>
          About {TRIAL_QUESTIONS} questions, under {TRIAL_MINUTES} minutes.
        </li>
        <li>You get a one-page summary, and can ask {ownerName} for an invitation.</li>
        <li>
          If {ownerName} invites you, the full interview picks up from your answers and ends in a complete write-up of
          what you need built.
        </li>
        <li>You’re talking to an AI. {capital(ownerName)} can read what you type.</li>
        <li>Don’t share passwords, ID or card numbers, or anyone’s private records.</li>
        <li>
          Unless {ownerName} invites you, it’s deleted after {TRIAL_DAYS} days. The AI provider, Anthropic, also keeps
          it for 30 days.
        </li>
      </ul>
      <Form onSubmit={(data) => send.mutate({ email: String(data.get('email')).trim() })}>
        <Field label="Your email" name="email" type="email" autoComplete="email" />
        <ErrorNote message={send.error && emailProblem(send.error.message)} />
        <Button type="submit" disabled={send.isPending}>
          {send.isPending ? 'Sending…' : 'Email me a link'}
        </Button>
      </Form>
      <p className="text-sm text-muted-foreground">One try for each email address.</p>
    </Screen>
  )
}

const capital = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)

/** A refused address comes back as the validator's list, not as a sentence. */
const emailProblem = (message: string) =>
  message.startsWith('[') ? 'Enter an email address like name@example.com.' : message

/** A press, so a mail scanner that only loads the page can't use the link up. */
function Start({ token }: { token: string }) {
  const me = useQuery(trpc.me.queryOptions())
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const open = async () => {
    setBusy(true)
    setError(null)
    const result = await authClient.$fetch<{ projectId: string }>('/trial/accept', { method: 'POST', body: { token } })
    if (result.data) return window.location.assign(`/interview/${result.data.projectId}`)
    setBusy(false)
    setError(errorWords(result.error))
  }

  return (
    <Screen place="link" title="Ready to try it" hint="This opens your questions on this device.">
      {me.data && (
        <p className="leading-6">
          You’re signed in as <strong>{me.data.email}</strong>. Opening this signs that account out here.
        </p>
      )}
      <ErrorNote message={error} />
      <Button onClick={open} disabled={busy}>
        {busy ? 'Opening…' : 'Open my questions'}
      </Button>
      <Button variant="link" asChild>
        <Link to="/try">Ask for a new link</Link>
      </Button>
    </Screen>
  )
}
