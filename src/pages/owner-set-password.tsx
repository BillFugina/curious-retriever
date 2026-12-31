import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ErrorNote, Field, Form, Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { authClient, errorWords } from '@/lib/auth-client'

/** Without a token: ask for the email. With one (from that email): choose the password. */
export function OwnerSetPassword() {
  const [params] = useSearchParams()
  const token = params.get('token')
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(
    params.get('error') ? 'That link has expired. Ask for a new one.' : null,
  )
  const [busy, setBusy] = useState(false)

  const submit = async (data: FormData) => {
    setBusy(true)
    setError(null)
    const result = token
      ? await authClient.resetPassword({ token, newPassword: String(data.get('password')) })
      : await authClient.requestPasswordReset({
          email: String(data.get('email')).trim(),
          redirectTo: '/owner/set-password',
        })
    setBusy(false)
    if (result.error) setError(errorWords(result.error))
    else setDone(true)
  }

  if (done) {
    return (
      <Screen
        place="done"
        title={token ? 'Password set' : 'Check your email'}
        hint={token ? 'Sign in with it now.' : 'If that’s the owner’s address, a link is on its way for 15 minutes.'}
      >
        <Button variant="link" className="self-start" asChild>
          <Link to="/owner">Go to owner sign-in</Link>
        </Button>
      </Screen>
    )
  }

  return (
    <Screen
      place="choose"
      title={token ? 'Choose a password' : 'Set your password'}
      hint={token ? 'At least 12 characters.' : null}
    >
      <Form onSubmit={submit}>
        {token ? (
          <Field label="New password" name="password" type="password" minLength={12} autoComplete="new-password" />
        ) : (
          <Field label="Owner email" name="email" type="email" autoComplete="username" />
        )}
        <ErrorNote message={error} />
        <Button type="submit" disabled={busy}>
          {token ? 'Save password' : 'Email me a link'}
        </Button>
      </Form>
    </Screen>
  )
}
