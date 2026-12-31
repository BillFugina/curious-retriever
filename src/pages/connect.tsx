import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, Navigate, useLocation } from 'react-router'
import { LoadProblem } from '@/components/load-problem'
import { ErrorNote, Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { authClient, errorWords } from '@/lib/auth-client'
import { trpc } from '@/lib/trpc'

const CAN = [
  'Read your projects and interviews, and write their documents',
  'Start a project and email the invitation',
  'Add questions, and answer open ones',
  'Sign off a document, once you say yes',
  'Invite or decline people who tried the app, once you say yes',
]

/** Where the approval goes back to, in words. Only these can register (server/auth.ts). */
function destination(redirect: string | null) {
  if (!redirect || !URL.canParse(redirect)) return null
  const { hostname } = new URL(redirect)
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname) ? 'a program on this computer' : hostname
}

/**
 * The owner's yes to an app that asked to connect. Better Auth sends them here,
 * signed in, with a signed query; answering sends them back to the app.
 */
export function Connect() {
  const { search } = useLocation()
  const query = new URLSearchParams(search)
  const clientId = query.get('client_id') ?? ''
  const signed = Boolean(clientId && query.get('sig'))
  const me = useQuery(trpc.me.queryOptions())
  /** Which answer is on its way. */
  const [busy, setBusy] = useState<'yes' | 'no' | null>(null)
  const [failed, setFailed] = useState<{ words: string | null; again: boolean } | null>(null)
  const app = useQuery({
    queryKey: ['oauth-public-client', clientId],
    enabled: signed && me.data?.role === 'owner',
    retry: false,
    queryFn: async () => {
      const found = await authClient.$fetch<{ client_name?: string }>('/oauth2/public-client', {
        query: { client_id: clientId },
      })
      if (found.error) throw new Error('That app isn’t registered here. Start again from the app.')
      return found.data
    },
  })

  if (!signed) {
    return (
      <Screen
        place="nothing to connect"
        title="Nothing to connect"
        hint="This page opens when an app asks to connect. Start from the app."
      />
    )
  }
  if (me.isPending) return <Screen place={null} title="One moment…" />
  if (me.isError) return <LoadProblem error={me.error} retry={() => me.refetch()} />
  if (!me.data) return <Navigate to={`/owner${search}`} replace />
  if (me.data.role !== 'owner') return <Screen place="not the owner" title="Only the owner can connect an app" />
  if (!me.data.twoFactorEnabled) {
    return (
      <Screen place="second step" title="Set up your second step first" hint="Then start again from the app.">
        <Button asChild>
          <Link to="/owner/two-factor">Set it up</Link>
        </Button>
      </Screen>
    )
  }
  if (app.isPending) return <Screen place={null} title="One moment…" />
  if (app.isError) return <LoadProblem error={app.error} retry={() => app.refetch()} />

  const name = app.data.client_name?.slice(0, 60) || 'this app'
  const to = destination(query.get('redirect_uri'))

  const answer = async (accept: boolean) => {
    setBusy(accept ? 'yes' : 'no')
    setFailed(null)
    const result = await authClient.$fetch<{ url?: string }>('/oauth2/consent', { method: 'POST', body: { accept } })
    if (result.error) {
      setBusy(null)
      setFailed({ words: errorWords(result.error), again: result.error.status === 403 })
      return
    }
    if (result.data.url) window.location.assign(result.data.url)
  }

  return (
    <Screen
      place="allow"
      title={`Let ${name} work for you?`}
      hint="It will act as you in Curious Retriever until you disconnect it."
    >
      <ul>
        {CAN.map((line) => (
          <li key={line} className="flex gap-2.5 border-b border-line py-2.5 leading-6">
            <span aria-hidden="true" className="font-extrabold text-link">
              ✓
            </span>
            <span>{line}</span>
          </li>
        ))}
      </ul>
      <p className="leading-6 text-muted-foreground">
        It can’t read your private notes or change how you sign in.
        {to && ` Your yes goes to ${to}. If you didn’t just start this, don’t connect.`}
      </p>
      <div className="mt-auto flex flex-col gap-2 pt-2">
        <ErrorNote message={failed?.words} />
        {failed?.again && (
          <Button variant="link" asChild>
            <Link to={`/owner${search}`}>Sign in again</Link>
          </Button>
        )}
        <Button disabled={busy !== null} onClick={() => void answer(true)}>
          {busy === 'yes' ? 'Connecting…' : 'Connect'}
        </Button>
        <Button variant="link" disabled={busy !== null} onClick={() => void answer(false)}>
          Don’t connect
        </Button>
      </div>
    </Screen>
  )
}
