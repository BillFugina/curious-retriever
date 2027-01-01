import { useMutation, useQuery } from '@tanstack/react-query'
import { LoadProblem } from '@/components/load-problem'
import { ErrorNote } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { dayAgo } from '@/lib/ago'
import { isRefusal, trpc } from '@/lib/trpc'

function save({ name, type, data }: { name: string; type: string; data: string }) {
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], { type }))
  // Always saved, never opened here: the file came from the client.
  const link = Object.assign(window.document.createElement('a'), { href: url, download: name })
  link.click()
  URL.revokeObjectURL(url)
}

/** Every question and answer, newest first, in the sessions they happened in. */
export function Transcript({ id }: { id: string }) {
  const found = useQuery(trpc.owner.transcript.queryOptions({ id }))
  const file = useMutation(trpc.owner.file.mutationOptions({ onSuccess: save }))

  if (found.isPending) return <p role="status">One moment…</p>
  if (found.isError && (!found.data || isRefusal(found.error))) {
    return <LoadProblem error={found.error} retry={() => found.refetch()} />
  }
  const { sessions } = found.data
  if (!sessions.length) {
    return <p className="leading-6 text-muted-foreground">Nothing yet. What your client answers shows here.</p>
  }

  return (
    <div className="flex max-w-[600px] flex-col gap-4.5">
      <ErrorNote message={file.error?.message} />
      {sessions.map((session) => (
        <section key={session.number} className="flex flex-col gap-4.5">
          <h2 className="font-bold text-muted-foreground">
            Session {session.number} · {dayAgo(session.startedAt)}
          </h2>
          {session.exchanges.map((e) => (
            <article key={e.number} className="flex flex-col gap-1.5">
              {e.topic && <p className="text-sm font-extrabold break-words text-link">{e.topic}</p>}
              <h3 className="leading-6 font-bold break-words">{e.question}</h3>
              {e.answer === null ? (
                <p className="leading-6 text-muted-foreground">
                  {e.setAside ? 'Set aside to come back to' : 'Not answered yet'}
                </p>
              ) : (
                <p className="rounded-control bg-note px-3.5 py-2.5 leading-6 break-words whitespace-pre-wrap">
                  {e.answer}
                </p>
              )}
              {e.files.map((f) => (
                <Button
                  key={f.id}
                  variant="link"
                  className="self-start text-left break-all"
                  disabled={file.isPending}
                  onClick={() => file.mutate({ id, fileId: f.id })}
                >
                  {f.name} · Download
                </Button>
              ))}
            </article>
          ))}
        </section>
      ))}
    </div>
  )
}
