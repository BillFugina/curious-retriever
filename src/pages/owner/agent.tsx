import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { LoadProblem } from '@/components/load-problem'
import { Remove } from '@/components/remove'
import { ErrorNote, Screen, Section } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { ago } from '@/lib/ago'
import { trpc } from '@/lib/trpc'

const day = (date: Date) => date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

/** Something to paste somewhere else, and a button to copy it. */
function CopyBox({ value, what }: { value: string; what: string }) {
  const [copied, setCopied] = useState<boolean | null>(null)
  const copy = () =>
    navigator.clipboard.writeText(value).then(
      () => setCopied(true),
      () => setCopied(false),
    )
  return (
    <div className="flex flex-col items-start gap-1 rounded-control bg-note px-4.5 pt-3 pb-1">
      <code className="text-sm leading-5 wrap-anywhere">{value}</code>
      <Button variant="link" aria-label={`Copy ${what}`} onClick={() => void copy()}>
        Copy
      </Button>
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {copied === null ? '' : copied ? 'Copied.' : 'Couldn’t copy. Select the text above instead.'}
      </p>
    </div>
  )
}

/** One of the two ways to connect: where it is saved, then what to do. */
function Way({ title, saved, children }: { title: string; saved: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 rounded-control border-[1.5px] border-line bg-paper p-4">
      <div className="flex flex-col gap-1">
        <h3 className="text-lg font-bold">{title}</h3>
        <p className="leading-6 text-muted-foreground">{saved}</p>
      </div>
      <ol className="flex list-decimal flex-col gap-3 pl-5 leading-6 marker:font-bold">{children}</ol>
    </div>
  )
}

/** Part of the setup: open while nothing is connected, then folded under its title. */
function Setup({
  title,
  hint,
  folded,
  children,
}: {
  title: string
  hint: string
  folded: boolean
  children: ReactNode
}) {
  if (!folded) {
    return (
      <Section title={title} hint={hint}>
        {children}
      </Section>
    )
  }
  return (
    <details>
      <summary className="min-h-11 cursor-pointer py-2.5 font-bold text-link">{title}</summary>
      <div className="flex flex-col gap-4.5 pt-1 pb-3">
        <p className="leading-6 text-muted-foreground">{hint}</p>
        {children}
      </div>
    </details>
  )
}

/** The two ways to add this app to Claude, and what differs between them. */
function Connect({ address, folded }: { address: string; folded: boolean }) {
  return (
    <Setup
      title={folded ? 'Connect Claude somewhere else' : 'Connect Claude'}
      folded={folded}
      hint="There are two ways. Both sign in as you and do the same things. What differs is where the setup is saved."
    >
      <Way
        title="As a connector"
        saved="Saved in your Claude account. It works in Claude chats, and in Claude Code signed in with that account. Start here."
      >
        <li>In Claude’s settings, open Connectors and add a custom connector.</li>
        <li>
          <div className="flex flex-col gap-2">
            <span>Paste this as the server URL:</span>
            <CopyBox value={address} what="the address" />
          </div>
        </li>
        <li>Leave the OAuth client on automatic registration, add it, then sign in here and approve.</li>
      </Way>
      <Way
        title="With a command, for Claude Code only"
        saved="Saved on the computer where you run it. Use this if Claude Code signs in with a different account or an API key."
      >
        <li>
          <div className="flex flex-col gap-2">
            <span>In a terminal, add the app for all your folders:</span>
            <CopyBox
              value={`claude mcp add --scope user --transport http curious-retriever ${address}`}
              what="the add command"
            />
          </div>
        </li>
        <li>
          <div className="flex flex-col gap-2">
            <span>Then sign in and approve:</span>
            <CopyBox value="claude mcp login curious-retriever" what="the sign-in command" />
          </div>
        </li>
      </Way>
    </Setup>
  )
}

/** How Claude Code can be woken by what happens here, and what it can't. */
function Events({ folded }: { folded: boolean }) {
  return (
    <Setup
      title="Have Claude Code tell you"
      folded={folded}
      hint="A beta in Claude Code. It needs the command way of connecting, and works while that terminal session is open. Claude chats and connectors can’t do this yet, so email is still how you’ll hear."
    >
      <ol className="flex list-decimal flex-col gap-3 pl-5 leading-6 marker:font-bold">
        <li>
          <div className="flex flex-col gap-2">
            <span>Start Claude Code like this:</span>
            <CopyBox value="CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1 claude" what="the start command" />
          </div>
        </li>
        <li>
          <div className="flex flex-col gap-2">
            <span>Then ask it:</span>
            <CopyBox value="Subscribe to needs_input and ready_to_build from curious-retriever" what="the request" />
          </div>
        </li>
      </ol>
      <div className="flex flex-col gap-2 leading-6">
        <h3 className="text-lg font-bold">What it can tell you</h3>
        <p>
          <strong>Needs input:</strong> a question or disagreement to answer, or a sign-off.
        </p>
        <p>
          <strong>Ready to build:</strong> you’ve signed the document off.
        </p>
      </div>
    </Setup>
  )
}

/** Running your side from your own agent: what's connected, how to add it and what it did. */
export function Agent() {
  const queries = useQueryClient()
  const agent = useQuery(trpc.owner.agent.queryOptions())
  const disconnect = useMutation(
    trpc.owner.disconnectApp.mutationOptions({
      onSuccess: () => queries.invalidateQueries(trpc.owner.agent.queryFilter()),
    }),
  )

  if (agent.isPending) return <Screen place={null} title="One moment…" />
  if (agent.isError) return <LoadProblem error={agent.error} retry={() => agent.refetch()} />

  const { address, apps, events } = agent.data
  const connected = apps.length > 0
  const setup = (
    <>
      <Connect address={address} folded={connected} />
      <Events folded={connected} />
    </>
  )
  return (
    <Screen
      place="agent"
      title="Your agent"
      hint="Invite, follow, answer and fetch the document from Claude."
      action={
        <Button variant="link" asChild>
          <Link to="/">All projects</Link>
        </Button>
      }
    >
      <Section title="Connected">
        {!connected ? (
          <p className="leading-6 text-muted-foreground">
            Nothing yet. Connect Claude with the steps below, and it shows here with when it was last used.
          </p>
        ) : (
          <ul className="flex flex-col gap-2.5">
            {apps.map((app) => (
              <li
                key={app.clientId}
                className="flex flex-col items-start rounded-control border-[1.5px] border-line bg-paper px-4 pt-3 pb-1"
              >
                <span className="font-extrabold break-all">{app.name}</span>
                <span className="text-sm leading-5 text-muted-foreground">
                  {app.lastUsedAt ? `Last used ${ago(app.lastUsedAt)}` : 'Not used yet'} · connected{' '}
                  {day(app.connectedAt)}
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
      {connected ? (
        <Section title="Setup steps">
          <div className="flex flex-col">{setup}</div>
        </Section>
      ) : (
        setup
      )}
      {events.length > 0 && (
        <Section title="What it did">
          <ul>
            {events.map((event) => (
              <li key={event.id} className="flex flex-col gap-0.5 border-b border-line py-2.5">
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
