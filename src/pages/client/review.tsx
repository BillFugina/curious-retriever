import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useState, type FormEvent } from 'react'
import { LoadProblem } from '@/components/load-problem'
import { PartLines } from '@/components/part-lines'
import { ErrorNote, Screen } from '@/components/screen'
import { SignOut } from '@/components/sign-out'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { trpc } from '@/lib/trpc'
import { LIMITS } from '../../../server/inputs'
import { partTitle, type PartKey } from '../../../server/parts'
import type { AppRouter } from '../../../server/router'

type ClientDocument = inferRouterOutputs<AppRouter>['client']['document']
type Written = Extract<ClientDocument, { stage: 'written' }>
type Part = Written['parts'][number]

/** Every step returns the document as it now stands, so the page just shows it. */
function useStep(id: string) {
  const queries = useQueryClient()
  const onSuccess = (next: ClientDocument) => queries.setQueryData(trpc.client.document.queryKey({ id }), next)
  const onError = () => queries.invalidateQueries(trpc.client.document.queryFilter({ id }))
  return { onSuccess, onError }
}

/** After the interview: the client checks what was written, one part at a time. */
export function Review({ id, closing }: { id: string; closing: string }) {
  const step = useStep(id)
  const found = useQuery({
    ...trpc.client.document.queryOptions({ id }),
    // Someone who reloads while it is being written sees it arrive.
    refetchInterval: (query) => (query.state.data?.stage === 'writing' ? 5000 : false),
  })
  const write = useMutation(trpc.client.writeDocument.mutationOptions(step))
  const [opened, setOpened] = useState<PartKey | null>(null)
  const [left, setLeft] = useState(false)

  if (!found.data) {
    if (found.isError) return <LoadProblem error={found.error} retry={() => found.refetch()} />
    return <Screen title="One moment…" />
  }
  const view = found.data
  const { ownerName } = view

  if (write.isPending || view.stage === 'writing') {
    return <Working title="Writing it up…" note="This can take a few minutes. Your answers are saved." />
  }
  if (view.stage !== 'written') {
    return (
      <Screen title="That’s everything" hint={closing} action={<SignOut />}>
        {view.stage === 'unwritten' ? (
          <>
            <p className="leading-6">Next, check what we wrote down. {ownerName} reads it after you.</p>
            <ErrorNote message={write.error?.message} />
            <Button onClick={() => write.mutate({ id })}>{write.isError ? 'Try again' : 'Check what we wrote'}</Button>
          </>
        ) : (
          <p className="leading-6">
            {view.stage === 'budget'
              ? `Please tell ${ownerName} that the write-up has paused. They can take it from here.`
              : `${ownerName} has what you told us. There’s nothing else to do here.`}
          </p>
        )}
      </Screen>
    )
  }
  if (left) {
    return (
      <Screen title="Your checks are saved" hint="Come back whenever you like." action={<SignOut />}>
        <Button onClick={() => setLeft(false)}>Continue</Button>
      </Screen>
    )
  }

  // The part they opened, or else the next one still to check.
  const current =
    view.parts.find((p) => p.key === opened) ?? (view.signedOff ? undefined : view.parts.find((p) => !p.checked))
  if (!current) return <AllChecked view={view} open={setOpened} />

  return (
    <Checking
      key={`${current.key}-${current.revision}`}
      id={id}
      view={view}
      part={current}
      open={setOpened}
      leave={() => setLeft(true)}
    />
  )
}

function Working({ title, note, saved }: { title: string; note: string; saved?: string }) {
  return (
    <Screen title={title}>
      {saved && (
        <div className="rounded-control bg-track/40 px-4.5 py-3.5">
          <p className="text-sm text-muted-foreground">What you said</p>
          <p className="max-h-40 overflow-y-auto font-semibold break-words whitespace-pre-wrap">{saved}</p>
        </div>
      )}
      <div role="status" className="flex flex-col gap-3">
        <p className="text-muted-foreground">{note}</p>
        {['w-full', 'w-11/12', 'w-3/5'].map((width) => (
          <div key={width} className={`h-4.5 animate-pulse rounded-sm bg-track motion-reduce:animate-none ${width}`} />
        ))}
      </div>
    </Screen>
  )
}

function Progress({ parts, at }: { parts: Part[]; at: PartKey }) {
  const checked = parts.filter((p) => p.checked).length
  return (
    <div className="flex flex-col gap-2">
      <div
        role="progressbar"
        aria-label="Parts checked"
        aria-valuemin={0}
        aria-valuemax={parts.length}
        aria-valuenow={checked}
        className="flex gap-1"
      >
        {parts.map((p) => (
          <div key={p.key} className={`h-1.5 flex-1 rounded-full ${p.checked ? 'bg-ring' : 'bg-track'}`} />
        ))}
      </div>
      <p className="text-sm text-muted-foreground">
        Checking what we wrote: part {parts.findIndex((p) => p.key === at) + 1} of {parts.length}
      </p>
    </div>
  )
}

function Checking({
  id,
  view,
  part,
  open,
  leave,
}: {
  id: string
  view: Written
  part: Part
  open: (key: PartKey | null) => void
  leave: () => void
}) {
  const step = useStep(id)
  const check = useMutation(trpc.client.checkPart.mutationOptions(step))
  const fix = useMutation(trpc.client.fixPart.mutationOptions(step))
  const [fixing, setFixing] = useState(false)
  const [text, setText] = useState('')
  const [missing, setMissing] = useState(false)

  const which = { id, version: view.version, key: part.key }
  const changed = part.lines.some((l) => l.changed)
  const also = view.parts.filter((p) => p.key !== part.key && !p.checked && p.lines.some((l) => l.changed))

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!text.trim()) return setMissing(true)
    setMissing(false)
    // Stay on this part, whichever parts the correction changes.
    open(part.key)
    fix.mutate(
      { ...which, correction: text },
      {
        onSuccess: () => {
          setFixing(false)
          setText('')
        },
      },
    )
  }

  if (fix.isPending) return <Working title="Updating it…" note="This can take a minute." saved={text} />

  return (
    <Screen
      title={partTitle(part.key)}
      hint={
        fixing
          ? null
          : view.signedOff
            ? `${view.ownerName} has signed it off.`
            : changed
              ? 'We changed what’s marked below. Is it right now?'
              : 'This is what we wrote down from your answers. Is it right, and is anything missing?'
      }
      action={
        <Button variant="link" onClick={leave}>
          Save and exit
        </Button>
      }
      above={<Progress parts={view.parts} at={part.key} />}
    >
      <PartLines lines={part.lines} />
      {also.length > 0 && (
        <p role="status" className="leading-6">
          We also changed {also.map((p) => `“${partTitle(p.key)}”`).join(', ')}. Please check again.
        </p>
      )}
      <ErrorNote message={fix.error?.message ?? check.error?.message} />
      {fixing ? (
        <form noValidate className="flex flex-col gap-3" onSubmit={submit}>
          <label className="flex flex-col gap-2">
            <span className="text-base font-bold">What’s wrong or missing?</span>
            <Textarea
              value={text}
              autoFocus
              maxLength={LIMITS.answer}
              aria-invalid={missing || undefined}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          {missing && (
            <p role="alert" className="text-sm leading-5 text-destructive">
              Say what should change.
            </p>
          )}
          <Button type="submit">{fix.isError ? 'Try again' : 'Update this part'}</Button>
          <Button type="button" variant="link" onClick={() => setFixing(false)}>
            Cancel
          </Button>
        </form>
      ) : (
        <div className="flex flex-col gap-2">
          {!view.signedOff && !part.checked && (
            <Button
              disabled={check.isPending}
              onClick={() => check.mutate({ ...which, revision: part.revision }, { onSuccess: () => open(null) })}
            >
              {check.isPending ? 'Saving…' : 'Yes, that’s right'}
            </Button>
          )}
          {!view.signedOff && (
            <Button variant="link" onClick={() => setFixing(true)}>
              Something’s wrong or missing
            </Button>
          )}
          {(part.checked || view.signedOff) && (
            <Button variant="link" onClick={() => open(null)}>
              {view.signedOff || view.parts.every((p) => p.checked) ? 'Back to all parts' : 'Go to the next part'}
            </Button>
          )}
        </div>
      )}
    </Screen>
  )
}

function AllChecked({ view, open }: { view: Written; open: (key: PartKey) => void }) {
  const { ownerName, signedOff, parts } = view
  return (
    <Screen
      title={signedOff ? `${ownerName} has signed it off` : `You’ve checked all ${parts.length} parts`}
      hint={
        signedOff
          ? 'There’s nothing else to do here. You can still read what was written.'
          : `${ownerName} reads it next. Until ${ownerName} signs it off, you can open any part and change it.`
      }
      action={<SignOut />}
    >
      <ul>
        {parts.map((p) => (
          <li key={p.key} className="border-b border-track">
            <button
              type="button"
              onClick={() => open(p.key)}
              className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 rounded-sm text-left font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring"
            >
              <span>{partTitle(p.key)}</span>
              <span className="text-[13px] font-bold text-link">✓ Checked</span>
            </button>
          </li>
        ))}
      </ul>
    </Screen>
  )
}
