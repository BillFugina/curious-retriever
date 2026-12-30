import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { trpc } from '@/lib/trpc'
import { LIMITS } from '../../../server/inputs'
import type { PartKey } from '../../../server/parts'
import type { AppRouter } from '../../../server/router'

type ClientDocument = inferRouterOutputs<AppRouter>['client']['document']

/**
 * What the client says is wrong with one part. The server keeps their words
 * until the correction is made or they delete it.
 */
export function useCorrection(id: string, version: number, part: { key: PartKey; draft: string }) {
  const queries = useQueryClient()
  const onSuccess = (next: ClientDocument) => queries.setQueryData(trpc.client.document.queryKey({ id }), next)
  const onError = () => queries.invalidateQueries(trpc.client.document.queryFilter({ id }))
  const save = useMutation(trpc.client.saveCorrection.mutationOptions({ onSuccess, onError }))
  const fix = useMutation(trpc.client.fixPart.mutationOptions({ onSuccess, onError }))
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [missing, setMissing] = useState(false)
  const which = { id, version, key: part.key }

  const store = (draft: string, then: () => void) => {
    fix.reset()
    save.reset()
    if (draft.trim() === part.draft) return then()
    save.mutate({ ...which, draft }, { onSuccess: then })
  }
  return {
    fix,
    save,
    open,
    text,
    setText,
    missing,
    draft: part.draft,
    error: fix.error?.message ?? save.error?.message,
    start: () => {
      setText(part.draft)
      setMissing(false)
      setOpen(true)
    },
    /** Puts the form away, or leaves the page, once the words are safe. */
    putAway: (then?: () => void) => {
      if (!open) return then?.()
      store(text, () => {
        setOpen(false)
        then?.()
      })
    },
    remove: () => store('', () => setOpen(false)),
    send: (then?: () => void) => {
      if (!text.trim()) return setMissing(true)
      setMissing(false)
      save.reset()
      fix.mutate(
        { ...which, correction: text },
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
  const { text, setText, missing, fix, save, putAway } = correction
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
      <Button type="submit" disabled={disabled || save.isPending}>
        {fix.isError ? 'Try again' : action}
      </Button>
      <Button type="button" variant="link" disabled={save.isPending} onClick={() => putAway()}>
        {save.isPending ? 'Saving…' : text.trim() ? 'Finish this later' : 'Cancel'}
      </Button>
    </form>
  )
}

/** Their words from before, until they finish or delete them. */
export function KeptCorrection({ correction }: { correction: Correction }) {
  const { draft, start, remove, save } = correction
  return (
    <section className="flex flex-col gap-3">
      <div className="rounded-control bg-track/40 px-4.5 py-3.5">
        <h2 className="text-sm font-bold text-muted-foreground">Your correction, not made yet</h2>
        <p className="mt-1 max-h-40 overflow-y-auto leading-6 break-words whitespace-pre-wrap">{draft}</p>
      </div>
      <Button disabled={save.isPending} onClick={start}>
        Finish my correction
      </Button>
      <Button variant="link" disabled={save.isPending} onClick={remove}>
        {save.isPending ? 'Deleting…' : 'Delete it'}
      </Button>
    </section>
  )
}
