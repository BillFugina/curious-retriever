import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { trpc } from '@/lib/trpc'
import { LIMITS } from '../../../server/inputs'
import type { AppRouter } from '../../../server/router'

type ClientDocument = inferRouterOutputs<AppRouter>['client']['document']
export type Written = Extract<ClientDocument, { stage: 'written' }>

/**
 * Every step returns the document as it now stands, so the page just shows it.
 * They go one at a time, and an older answer still on its way is dropped, so
 * nothing newer can be put back to how it was.
 */
export function useStep(id: string) {
  const queries = useQueryClient()
  const onSuccess = async (next: ClientDocument) => {
    await queries.cancelQueries(trpc.client.document.queryFilter({ id }))
    queries.setQueryData(trpc.client.document.queryKey({ id }), next)
  }
  const onError = () => queries.invalidateQueries(trpc.client.document.queryFilter({ id }))
  return { onSuccess, onError, scope: { id: `document-${id}` } }
}

/**
 * What the client says is wrong with one part. The server keeps their words
 * until the correction is made or they delete it.
 */
export function useCorrection(id: string, view: Written, part: Written['parts'][number]) {
  const step = useStep(id)
  const save = useMutation(trpc.client.saveCorrection.mutationOptions(step))
  const fix = useMutation(trpc.client.fixPart.mutationOptions(step))
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [missing, setMissing] = useState(false)
  /** The kept words the form started from, or last sent. */
  const [known, setKnown] = useState('')
  const [sent, setSent] = useState<{ words: string; after: number } | null>(null)
  /** What just happened, for a screen reader. Null until they put the form away. */
  const [said, setSaid] = useState<string | null>(null)
  const which = { id, version: view.version, key: part.key, seen: part.draft }

  // The answer can be lost on the way back, on a phone that slept, though the correction was made.
  if (sent && view.made.count > sent.after && view.made.last === sent.words && text.trim() === sent.words) {
    setSent(null)
    setOpen(false)
  }

  const store = (draft: string, then: () => void) => {
    fix.reset()
    save.reset()
    setSent(null)
    if (draft === part.draft) return then()
    setKnown(draft)
    save.mutate({ ...which, draft }, { onSuccess: then })
  }
  const close = (words: string) => {
    setOpen(false)
    setSaid(words)
  }
  return {
    fix,
    save,
    open,
    text,
    setText,
    missing,
    said,
    draft: part.draft,
    /** Words kept from another tab, which sending these would replace. */
    other: part.draft !== known && part.draft !== text.trim() ? part.draft : '',
    error: (open ? fix.error?.message : undefined) ?? save.error?.message,
    start: () => {
      fix.reset()
      save.reset()
      setSent(null)
      setText(part.draft)
      setKnown(part.draft)
      setMissing(false)
      setSaid(null)
      setOpen(true)
    },
    /** Puts the form away, or leaves the page, once the words are safe. An empty form changes nothing. */
    putAway: (then?: () => void) => {
      if (!open) return then?.()
      const words = text.trim()
      store(words || part.draft, () => {
        close(words ? 'Your correction is kept for later.' : '')
        then?.()
      })
    },
    remove: () => store('', () => close('Your correction is deleted.')),
    send: (then?: () => void) => {
      const words = text.trim()
      if (!words) return setMissing(true)
      setMissing(false)
      save.reset()
      setKnown(words)
      setSent({ words, after: view.made.count })
      fix.mutate(
        { ...which, correction: words, after: view.made.count },
        {
          onSuccess: () => {
            setOpen(false)
            then?.()
          },
        },
      )
    },
  }
}

type Correction = ReturnType<typeof useCorrection>

export function CorrectionForm({
  correction,
  action,
  disabled = false,
  send,
}: {
  correction: Correction
  /** What the button that sends it says. */
  action: string
  disabled?: boolean
  send: () => void
}) {
  const { text, setText, missing, other, fix, save, putAway } = correction
  const submit = (event: FormEvent) => {
    event.preventDefault()
    send()
  }
  return (
    <form noValidate className="flex flex-col gap-3" onSubmit={submit}>
      <label className="flex flex-col gap-2">
        <span className="text-base font-bold">What’s wrong or missing?</span>
        <Textarea
          value={text}
          autoFocus
          maxLength={LIMITS.answer}
          readOnly={save.isPending}
          aria-invalid={missing || undefined}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      {missing && (
        <p role="alert" className="text-sm leading-5 text-destructive">
          Say what should change.
        </p>
      )}
      {other && <Kept title="Also kept, maybe from another tab" words={other} />}
      <Button type="submit" disabled={disabled || save.isPending}>
        {fix.isError ? 'Try again' : action}
      </Button>
      <Button type="button" variant="link" disabled={save.isPending} onClick={() => putAway()}>
        {save.isPending ? 'Saving…' : text.trim() ? 'Finish this later' : 'Cancel'}
      </Button>
    </form>
  )
}

function Kept({ title, words }: { title: string; words: string }) {
  return (
    <div className="rounded-control bg-track/40 px-4.5 py-3.5">
      <h2 className="text-sm font-bold text-muted-foreground">{title}</h2>
      <p className="mt-1 max-h-40 overflow-y-auto leading-6 break-words whitespace-pre-wrap">{words}</p>
    </div>
  )
}

/** Their words from before, until they finish or delete them. */
export function KeptCorrection({ correction, start }: { correction: Correction; start: () => void }) {
  const { draft, said, remove, save } = correction
  return (
    <section className="flex flex-col gap-3">
      <Kept title="Your correction, not made yet" words={draft} />
      {/* The button they pressed is gone, so the keyboard goes on from here. */}
      <Button autoFocus={said !== null} disabled={save.isPending} onClick={start}>
        Finish my correction
      </Button>
      <Button variant="link" disabled={save.isPending} onClick={remove}>
        {save.isPending ? 'Deleting…' : 'Delete it'}
      </Button>
    </section>
  )
}

/** Tells a screen reader what became of the correction. Always there, so a change in it is heard. */
export function CorrectionStatus({ correction }: { correction: Correction }) {
  return (
    <p role="status" className="sr-only">
      {correction.said}
    </p>
  )
}
