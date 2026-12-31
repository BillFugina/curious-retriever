import QRCode from 'qrcode'
import { useState } from 'react'
import { ErrorNote, Field, Form, Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { authClient, errorWords } from '@/lib/auth-client'

interface Setup {
  qr: string
  secret: string
  backupCodes: string[]
}

/** Required once, before the owner can do anything. */
export function OwnerTwoFactor() {
  const [setup, setSetup] = useState<Setup | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const start = async (data: FormData) => {
    setBusy(true)
    setError(null)
    const result = await authClient.twoFactor.enable({ password: String(data.get('password')) })
    setBusy(false)
    if (result.error) return setError(errorWords(result.error))
    if (!('totpURI' in result.data)) return setError(errorWords({}))
    setSetup({
      qr: await QRCode.toDataURL(result.data.totpURI, { margin: 1, width: 220 }),
      secret: new URL(result.data.totpURI).searchParams.get('secret') ?? '',
      backupCodes: result.data.backupCodes,
    })
  }

  const confirm = async (data: FormData) => {
    setBusy(true)
    setError(null)
    const result = await authClient.twoFactor.verifyTotp({ code: String(data.get('code')).trim() })
    setBusy(false)
    if (result.error) setError(errorWords(result.error))
    else window.location.assign('/')
  }

  if (!setup) {
    return (
      <Screen
        place="start"
        title="Set up your second step"
        hint="You need an authenticator app. Enter your password to start."
      >
        <Form onSubmit={start}>
          <Field label="Password" name="password" type="password" autoComplete="current-password" />
          <ErrorNote message={error} />
          <Button type="submit" disabled={busy}>
            Continue
          </Button>
        </Form>
      </Screen>
    )
  }

  return (
    <Screen place="scan" title="Scan, save, then confirm" hint="Scan this with your authenticator app.">
      <img src={setup.qr} alt="QR code for your authenticator app" width={220} height={220} />
      <p className="leading-6 break-all text-muted-foreground">
        Can’t scan? Type this key into the app: <code>{setup.secret}</code>
      </p>
      <div className="flex flex-col gap-2">
        <h2 className="font-bold">Save these backup codes now. They aren’t shown again.</h2>
        <ul className="grid grid-cols-2 gap-1 font-mono">
          {setup.backupCodes.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
      </div>
      <Form onSubmit={confirm}>
        <Field label="Six-digit code from the app" name="code" inputMode="numeric" autoComplete="one-time-code" />
        <ErrorNote message={error} />
        <Button type="submit" disabled={busy}>
          Turn it on
        </Button>
      </Form>
    </Screen>
  )
}
