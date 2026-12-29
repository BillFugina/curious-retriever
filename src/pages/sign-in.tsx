import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Navigate } from 'react-router'
import { ErrorNote, Field, Form, Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { authClient, errorWords } from '@/lib/auth-client'
import { trpc } from '@/lib/trpc'

function EmailLinkForm({ button }: { button: string }) {
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const send = async (data: FormData) => {
    const email = String(data.get('email')).trim()
    setBusy(true)
    setError(null)
    const result = await authClient.signIn.magicLink({ email, callbackURL: '/', errorCallbackURL: '/link-expired' })
    setBusy(false)
    if (result.error) setError(errorWords(result.error))
    else setSentTo(email)
  }

  // The same words for every address, so this page doesn't reveal who has been invited.
  if (sentTo) {
    return (
      <div role="status" className="flex flex-col items-start gap-3">
        <p className="leading-6">
          Check your email. If <strong>{sentTo}</strong> has an interview, a link is on its way. It works once and lasts
          15 minutes.
        </p>
        <Button variant="link" onClick={() => setSentTo(null)}>
          Use a different address
        </Button>
      </div>
    )
  }

  return (
    <Form onSubmit={send}>
      <Field label="Your email" name="email" type="email" autoComplete="email" />
      <ErrorNote message={error} />
      <Button type="submit" disabled={busy}>
        {busy ? 'Sending…' : button}
      </Button>
    </Form>
  )
}

export function SignIn() {
  return (
    <Screen title="Sign in to your interview" hint="Use the address you were invited at. We email you a link.">
      <EmailLinkForm button="Email me a link" />
    </Screen>
  )
}

/**
 * A link works once, so opening it a second time lands here, sometimes right
 * after it signed the person in. Then there's nothing to renew.
 */
export function LinkExpired() {
  const me = useQuery(trpc.me.queryOptions())

  if (me.isPending) return <Screen title="One moment…" />
  if (me.data) return <Navigate to="/" replace />
  return (
    <Screen
      title="This sign-in link has expired"
      hint="Your interview is saved. We can email a fresh link to the address you were invited at."
    >
      <EmailLinkForm button="Email me a new link" />
    </Screen>
  )
}
