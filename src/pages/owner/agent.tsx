import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { LoadProblem } from '@/components/load-problem'
import { Remove } from '@/components/remove'
import { ErrorNote, Screen, Section } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { ago } from '@/lib/ago'
import { trpc } from '@/lib/trpc'

const day = (date: Date) => date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

/** The command that adds this app to Claude Code, and a button to copy it. */
function AddIt({ address }: { address: string }) {
  const command = `claude mcp add --transport http curious-retriever ${address}`
  const [copied, setCopied] = useState<boolean | null>(null)
  const copy = () =>
    navigator.clipboard.writeText(command).then(
      () => setCopied(true),
      () => setCopied(false),
    )
  return (
    <Section title="Add it once" hint="Run this in a terminal, then type /mcp in Claude Code to sign in.">
      <div className="flex flex-col items-start gap-1 rounded-control bg-track/40 px-4.5 pt-3 pb-1">
        <code className="text-sm leading-5 break-all">{command}</code>
        <Button variant="link" onClick={() => void copy()}>
          Copy
        </Button>
        <p role="status" className="text-sm text-muted-foreground empty:hidden">
          {copied === null ? '' : copied ? 'Copied.' : 'Couldn’t copy. Select the text above instead.'}
        </p>
      </div>
    </Section>
  )
}

/** Running your side from your own agent: how to add it, what's connected and what it did. */
export function Agent() {
  const queries = useQueryClient()
  const agent = useQuery(trpc.owner.agent.queryOptions())
  const disconnect = useMutation(
    trpc.owner.disconnectApp.mutationOptions({
      onSuccess: () => queries.invalidateQueries(trpc.owner.agent.queryFilter()),
    }),
  )

  if (agent.isPending) return <Screen title="One moment…" />
  if (agent.isError) return <LoadProblem error={agent.error} retry={() => agent.refetch()} />

  const { address, apps, events } = agent.data
  return (
    <Screen
      title="Your agent"
      hint="Invite, follow, answer and fetch the document from Claude Code."
      action={
        <Button variant="link" asChild>
          <Link to="/">All projects</Link>
        </Button>
      }
    >
      <AddIt address={address} />
      <Section title="Connected">
        {apps.length === 0 ? (
          <p className="leading-6 text-muted-foreground">Nothing yet.</p>
        ) : (
          <ul className="flex flex-col gap-2.5">
            {apps.map((app) => (
              <li
                key={app.clientId}
                className="flex flex-col items-start rounded-control border-2 border-input px-4 pt-3 pb-1"
              >
                <span className="font-extrabold break-all">{app.name}</span>
                <span className="text-sm leading-5 text-muted-foreground">
                  Connected {day(app.connectedAt)}
                  {app.lastUsedAt ? ` · last used ${ago(app.lastUsedAt)}` : ' · not used yet'}
                </span>
                <Remove
                  what={app.name}
                  label="Disconnect"
                  confirm="Yes, disconnect"
                  disabled={disconnect.isPending}
                  onRemove={() => disconnect.mutate({ clientId: app.clientId })}
                />
              </li>
            ))}
          </ul>
        )}
        <ErrorNote message={disconnect.error?.message} />
      </Section>
      {events.length > 0 && (
        <Section title="What it did">
          <ul>
            {events.map((event) => (
              <li key={event.id} className="flex flex-col gap-0.5 border-b border-track py-2.5">
                <span className="leading-6 break-words">{event.what}</span>
                <span className="text-sm leading-5 break-words text-muted-foreground">
                  {event.projectId && (
                    <>
                      <Link
                        to={`/projects/${event.projectId}`}
                        className="text-link underline-offset-4 hover:underline"
                      >
                        {event.projectName || event.clientName || 'the project'}
                      </Link>
                      {' · '}
                    </>
                  )}
                  {ago(event.at)}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </Screen>
  )
}
