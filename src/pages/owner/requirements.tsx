import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useState } from 'react'
import { PartLines } from '@/components/part-lines'
import { ErrorNote } from '@/components/screen'
import { Sheet } from '@/components/sheet'
import { Button } from '@/components/ui/button'
import { trpc } from '@/lib/trpc'
import { CHANGE_KINDS, partTitle } from '../../../server/parts'
import type { AppRouter } from '../../../server/router'

type Document = inferRouterOutputs<AppRouter>['owner']['document']

const day = (date: Date) => date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

function save({ filename, markdown }: { filename: string; markdown: string }) {
  const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown' }))
  const link = Object.assign(window.document.createElement('a'), { href: url, download: filename })
  link.click()
  URL.revokeObjectURL(url)
}

/** A step that can't be taken back takes two presses, and says what it does in between. */
function Confirm({
  label,
  question,
  yes,
  disabled,
  onYes,
  main = false,
}: {
  label: string
  question: string
  yes: string
  disabled: boolean
  onYes: () => void
  /** The screen's one main button. */
  main?: boolean
}) {
  const [asked, setAsked] = useState(false)
  if (!asked) {
    return (
      <Button
        variant={main ? 'default' : 'link'}
        className={main ? 'my-1' : 'self-start'}
        disabled={disabled}
        onClick={() => setAsked(true)}
      >
        {label}
      </Button>
    )
  }
  return (
    <div className="flex flex-col gap-1">
      <p className="leading-6">{question}</p>
      <span className="flex flex-wrap gap-x-6">
        <Button
          variant="link"
          autoFocus
          disabled={disabled}
          onClick={() => {
            setAsked(false)
            onYes()
          }}
        >
          {yes}
        </Button>
        <Button variant="link" onClick={() => setAsked(false)}>
          Cancel
        </Button>
      </span>
    </div>
  )
}

/** The list of changes as the owner signs it off: by kind, each with its place in the client's order. */
function ChangeParts({ parts }: { parts: NonNullable<Document['current']>['parts'] }) {
  const of = (key: string) => parts.find((p) => p.key === key)?.lines ?? []
  const ranked = of('changes').map((line, i) => ({ ...line, number: i + 1 }))
  return (
    <>
      {CHANGE_KINDS.map((kind) => {
        const some = ranked.filter((l) => l.label === kind)
        if (!some.length) return null
        return (
          <div key={kind} className="flex flex-col">
            <h3 className="font-bold">{GROUPS[kind]}</h3>
            <ul className="flex flex-col">
              {some.map((line) => (
                <li key={line.number} className="border-b border-line py-2 leading-6 break-words">
                  <strong>{line.number}.</strong> {line.text}
                </li>
              ))}
            </ul>
          </div>
        )
      })}
      {!ranked.length && <p className="leading-6 text-muted-foreground">No changes were noted.</p>}
      {parts
        .filter((p) => p.key !== 'changes' && (p.key === 'keep' || p.lines.length))
        .map((part) => (
          <div key={part.key} className="flex flex-col gap-2">
            <h3 className="font-bold">{partTitle(part.key)}</h3>
            <PartLines lines={part.lines} />
          </div>
        ))}
    </>
  )
}

const GROUPS = { New: 'New', Change: 'Changes', Fix: 'Fixes' } as const

function hint({ interview, writing, current, kind }: Document) {
  if (writing) return 'Working on it. This can take a few minutes.'
  if (current?.signedOffAt) return `Version ${current.version}, signed off ${day(current.signedOffAt)}.`
  if (current && kind === 'changes') {
    return current.checked === current.total
      ? `Version ${current.version}. Your client confirmed it. Numbers are their order of importance.`
      : `Version ${current.version}. Your client hasn’t confirmed it yet.`
  }
  if (current) {
    return current.checked === current.total
      ? `Version ${current.version}. Your client has checked every part.`
      : `Version ${current.version}. Your client has checked ${current.checked} of ${current.total} parts.`
  }
  if (interview === 'open') return 'The interview is still going. You can read a draft of what it has so far.'
  return 'The interview is over. It’s written when your client checks it, or you can write it now.'
}

/** The requirements document. Nothing shows until there is something to write it from. */
export function Requirements({ id }: { id: string }) {
  const queries = useQueryClient()
  const found = useQuery({
    ...trpc.owner.document.queryOptions({ id }),
    refetchInterval: (query) => (query.state.data?.writing ? 5000 : false),
  })
  const onSuccess = async (next: Document) => {
    // A look that set out before this press must not put the old document back.
    await queries.cancelQueries(trpc.owner.document.queryFilter({ id }))
    queries.setQueryData(trpc.owner.document.queryKey({ id }), next)
    void queries.invalidateQueries(trpc.owner.project.queryFilter())
    void queries.invalidateQueries(trpc.owner.interview.queryFilter())
  }
  const write = useMutation(trpc.owner.writeDocument.mutationOptions({ onSuccess }))
  const draft = useMutation(trpc.owner.draftDocument.mutationOptions({ onSuccess: save }))
  const download = useMutation(trpc.owner.exportDocument.mutationOptions({ onSuccess: save }))
  const sign = useMutation(trpc.owner.signOff.mutationOptions({ onSuccess }))
  const reopen = useMutation(trpc.owner.reopen.mutationOptions({ onSuccess }))

  const view = found.data
  if (!view) return <ErrorNote message={found.error?.message} />
  if (view.interview === 'none' && !view.versions.length) return null

  const { current, versions, interview, writing } = view
  const changes = view.kind === 'changes'
  const busy = writing || write.isPending || draft.isPending || sign.isPending || reopen.isPending
  const earlier = versions.filter((v) => v !== current?.version)

  return (
    <Sheet className="gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-bold">{changes ? 'The list of changes' : 'Requirements document'}</h2>
        <p className="leading-6 text-muted-foreground">{hint(view)}</p>
      </div>
      {current && (
        <>
          <Button
            variant="link"
            className="self-start"
            disabled={download.isPending}
            onClick={() => download.mutate({ id, version: current.version })}
          >
            Download as Markdown
          </Button>
          {/* The list is short enough to read where it is, so it starts open until it's signed off. */}
          <details open={changes && !current.signedOffAt}>
            <summary className="min-h-11 cursor-pointer py-2.5 font-bold text-link">Read it</summary>
            <div className="flex flex-col gap-4.5 pt-2">
              {changes ? (
                <ChangeParts parts={current.parts} />
              ) : (
                current.parts.map((part) => (
                  <div key={part.key} className="flex flex-col gap-2">
                    <h3 className="font-bold">{partTitle(part.key)}</h3>
                    <PartLines lines={part.lines} />
                  </div>
                ))
              )}
            </div>
          </details>
          {!current.signedOffAt && current.checked === current.total && interview === 'finished' && (
            <Confirm
              main
              label="Sign off"
              question="Sign it off? Your client can’t change this version after that."
              yes="Yes, sign it off"
              disabled={busy}
              onYes={() => sign.mutate({ id, version: current.version })}
            />
          )}
          {interview === 'finished' && (
            <Confirm
              label="Ask for another round"
              question="Open the interview again? It ends in a new version, and this one is kept. Send a new invitation afterwards so your client knows."
              yes="Yes, open it again"
              disabled={busy}
              onYes={() => reopen.mutate({ id })}
            />
          )}
        </>
      )}
      {!current && interview === 'finished' && view.ready && (
        <Button variant="link" className="self-start" disabled={busy} onClick={() => write.mutate({ id })}>
          {write.isPending || writing ? 'Writing…' : 'Write it now'}
        </Button>
      )}
      {!current && interview === 'open' && view.ready && view.answered > 0 && (
        <Button variant="link" className="self-start" disabled={busy} onClick={() => draft.mutate({ id })}>
          {draft.isPending ? 'Writing the draft…' : 'Download a draft'}
        </Button>
      )}
      {earlier.map((version) => (
        <Button
          key={version}
          variant="link"
          className="self-start"
          disabled={download.isPending}
          onClick={() => download.mutate({ id, version })}
        >
          Download version {version}
        </Button>
      ))}
      <ErrorNote
        message={
          write.error?.message ??
          draft.error?.message ??
          download.error?.message ??
          sign.error?.message ??
          reopen.error?.message
        }
      />
    </Sheet>
  )
}
