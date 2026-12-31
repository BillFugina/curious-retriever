import { useState } from 'react'
import { Link } from 'react-router'
import { ErrorNote, Field, Form, Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { authClient, errorWords } from '@/lib/auth-client'

/** When an app asked to connect, the sign-in answers with where to go next, and the auth client goes there. */
const goingOn = (data: unknown) => {
  const next = data as { redirect?: boolean; url?: string } | null
  return Boolean(next?.redirect && next.url)
}

/** Password, then the code from an authenticator app (or a backup code). */
export function OwnerSignIn() {
  const [step, setStep] = useState<'password' | 'code' | 'backup'>('password')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const connecting = new URLSearchParams(window.location.search).has('client_id')

  const signIn = async (data: FormData) => {
    setBusy(true)
    setError(null)
    const result = await authClient.signIn.email({
      email: String(data.get('email')).trim(),
      password: String(data.get('password')),
    })
    setBusy(false)
    if (result.error) return setError(errorWords(result.error))
    if (result.data && 'twoFactorRedirect' in result.data) return setStep('code')
    if (!goingOn(result.data)) window.location.assign('/')
  }

  const verify = async (data: FormData) => {
    const code = String(data.get('code')).trim()
    setBusy(true)
    setError(null)
    const result =
      step === 'backup'
        ? await authClient.twoFactor.verifyBackupCode({ code })
        : await authClient.twoFactor.verifyTotp({ code })
    setBusy(false)
    if (result.error) return setError(errorWords(result.error))
    if (!goingOn(result.data)) window.location.assign('/')
  }

  if (step === 'password') {
    return (
      <Screen place="password" title="Owner sign-in" hint={connecting ? 'Sign in to connect an app.' : null}>
        <Form onSubmit={signIn}>
          <Field label="Email" name="email" type="email" autoComplete="username" />
          <Field label="Password" name="password" type="password" autoComplete="current-password" />
          <ErrorNote message={error} />
          <Button type="submit" disabled={busy}>
            Sign in
          </Button>
        </Form>
        <Button variant="link" className="self-start" asChild>
          <Link to="/owner/set-password">Set or reset your password</Link>
        </Button>
      </Screen>
    )
  }

  return (
    <Screen place={step} title={step === 'code' ? 'Enter your six-digit code' : 'Enter a backup code'}>
      <Form key={step} onSubmit={verify}>
        <Field label="Code" name="code" autoComplete="one-time-code" inputMode={step === 'code' ? 'numeric' : 'text'} />
        <ErrorNote message={error} />
        <Button type="submit" disabled={busy}>
          Continue
        </Button>
      </Form>
      {/* A new button each time, so the keyboard doesn't stay on it past the new heading and box. */}
      <Button
        key={`switch-${step}`}
        variant="link"
        className="self-start"
        onClick={() => setStep(step === 'code' ? 'backup' : 'code')}
      >
        {step === 'code' ? 'Use a backup code' : 'Use my authenticator app'}
      </Button>
    </Screen>
  )
}
