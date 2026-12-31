import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Navigate, useLocation } from 'react-router'
import { LoadProblem } from '@/components/load-problem'
import { ErrorNote, Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { authClient, errorWords } from '@/lib/auth-client'
import { api, trpc } from '@/lib/trpc'
import { LinkExpired } from '@/pages/sign-in'

/** The token sits after "#", so it never reaches a server log or another site. */
export function Invite() {
  const token = useLocation().hash.slice(1)
  const me = useQuery(trpc.me.queryOptions())
  const invitation = useQuery({
    queryKey: ['invitation', token],
    queryFn: () => api.invitation.mutate({ token }),
    enabled: token.length >= 20,
    refetchOnWindowFocus: false,
  })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // Opening it needs a press, so a mail scanner that only loads the page can't use the link up.
  const open = async () => {
    setBusy(true)
    setError(null)
    const result = await authClient.$fetch<{ projectId: string }>('/invitation/accept', {
      method: 'POST',
      body: { token },
    })
    if (result.data) return window.location.assign(`/interview/${result.data.projectId}`)
    setBusy(false)
    setError(errorWords(result.error))
    if (result.error?.status === 400) await invitation.refetch()
  }

  if (token.length < 20) return <LinkExpired />
  if (invitation.isError) return <LoadProblem error={invitation.error} retry={() => invitation.refetch()} />
  if (invitation.isPending || me.isPending) return <Screen place={null} title="One moment…" />
  // Used or expired. Someone already signed in as a client has nothing to renew.
  if (!invitation.data) return me.data?.role === 'client' ? <Navigate to="/" replace /> : <LinkExpired />

  const { projectName, about, kind, ownerName } = invitation.data
  const subject = kind === 'changes' ? 'what you’d change in your app' : 'your software project'
  return (
    <Screen
      place="invited"
      dog="large"
      title={`${ownerName} invited you`}
      hint={`To chat with an AI agent about ${subject}, so ${ownerName} can help you make it happen. You go at your own pace, and ${ownerName} can read what you write.`}
    >
      {projectName && <p className="leading-6 font-bold break-words">{projectName}</p>}
      {about && <p className="leading-6 break-words whitespace-pre-wrap">{about}</p>}
      {me.data && (
        <p className="leading-6">
          You’re signed in as <strong>{me.data.email}</strong>. Opening this signs that account out here.
        </p>
      )}
      <ErrorNote message={error} />
      <Button onClick={open} disabled={busy}>
        {busy ? 'Opening…' : 'Open my interview'}
      </Button>
    </Screen>
  )
}
