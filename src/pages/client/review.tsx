import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useState } from 'react'
import { LoadProblem } from '@/components/load-problem'
import { PartLines } from '@/components/part-lines'
import { ErrorNote, Screen } from '@/components/screen'
import { SignOut } from '@/components/sign-out'
import { Button } from '@/components/ui/button'
import { trpc } from '@/lib/trpc'
import { ChangeList } from '@/pages/client/change-list'
import { CorrectionForm, KeptCorrection, useCorrection } from '@/pages/client/correction'
import { Working } from '@/pages/client/working'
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
    // Someone who reloads while it is being written or corrected sees it arrive.
    refetchInterval: ({ state: { data } }) =>
      data?.stage === 'writing' || (data?.stage === 'written' && data.updating) ? 5000 : false,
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
  const changes = view.kind === 'changes'

  if (write.isPending || view.stage === 'writing') {
    return <Working title="Writing it up…" note="This can take a few minutes. Your answers are saved." />
  }
  if (view.stage !== 'written') {
    return (
      <Screen title="That’s everything" hint={closing} action={<SignOut />}>
        {view.stage === 'unwritten' ? (
          <>
            <p className="leading-6">
              Next, {changes ? 'check your list of changes' : 'check what we wrote down'}. {ownerName} reads it after
              you.
            </p>
            <ErrorNote message={write.error?.message} />
            <Button onClick={() => write.mutate({ id })}>
              {write.isError ? 'Try again' : changes ? 'See my list' : 'Check what we wrote'}
            </Button>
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

  if (changes) return <ChangeList id={id} view={view} leave={() => setLeft(true)} />

  // The part they opened, or else the next one still to check.
  const current =
    view.parts.find((p) => p.key === opened) ?? (view.signedOff ? undefined : view.parts.find((p) => !p.checked))
  if (!current) return <AllChecked view={view} open={setOpened} />

  return <Checking key={current.key} id={id} view={view} part={current} open={setOpened} leave={() => setLeft(true)} />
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
  const correction = useCorrection(id, view.version, part)

  const which = { id, version: view.version, key: part.key }
  const changed = part.lines.some((l) => l.changed)
  const also = view.parts.filter((p) => p.key !== part.key && !p.checked && p.lines.some((l) => l.changed))

  // Stay on this part, whichever parts the correction changes.
  const send = () => {
    open(part.key)
    correction.send()
  }
  const toOthers = (
    <Button variant="link" onClick={() => open(null)}>
      {view.signedOff || view.parts.every((p) => p.checked) ? 'Back to all parts' : 'Go to the next part'}
    </Button>
  )

  if (correction.fix.isPending || view.updating) {
    const saved = correction.fix.isPending ? correction.text : part.draft
    return <Working title="Updating it…" note="This can take a minute." saved={saved} />
  }

  return (
    <Screen
      title={partTitle(part.key)}
      hint={
        correction.open
          ? changed && 'We changed what’s marked below.'
          : view.signedOff
            ? `${view.ownerName} has signed it off.`
            : changed
              ? 'We changed what’s marked below. Is it right now?'
              : 'This is what we wrote down from your answers. Is it right, and is anything missing?'
      }
      action={
        <Button variant="link" disabled={correction.save.isPending} onClick={() => correction.putAway(leave)}>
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
      <ErrorNote message={correction.error ?? check.error?.message} />
      {correction.open ? (
        <CorrectionForm correction={correction} action="Update this part" send={send} />
      ) : view.signedOff ? (
        toOthers
      ) : part.draft ? (
        <div className="flex flex-col gap-2">
          <KeptCorrection correction={correction} />
          {part.checked && toOthers}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {!part.checked && (
            <Button
              disabled={check.isPending}
              onClick={() => check.mutate({ ...which, revision: part.revision }, { onSuccess: () => open(null) })}
            >
              {check.isPending ? 'Saving…' : 'Yes, that’s right'}
            </Button>
          )}
          <Button variant="link" onClick={correction.start}>
            Something’s wrong or missing
          </Button>
          {part.checked && toOthers}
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
              <span className="text-[13px] font-bold text-link">
                {p.draft && !signedOff ? 'Unfinished correction' : '✓ Checked'}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Screen>
  )
}
