import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useEffect, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { why } from '@/lib/steps'
import { errorCode, trpc } from '@/lib/trpc'
import { LIMITS } from '../../../server/inputs'
import type { Line } from '../../../server/parts'
import type { AppRouter } from '../../../server/router'

type ClientDocument = inferRouterOutputs<AppRouter>['client']['document']
export type Written = Extract<ClientDocument, { stage: 'written' }>

/**
 * Every step returns the document as it now stands, so the page just shows it.
 * They go one at a time. Without a connection they fail at once, rather than
 * seem to be under way.
 */
export function useStep(id: string) {
  const queries = useQueryClient()
  const onSuccess = (next: ClientDocument) => {
    queries.setQueryData(trpc.client.document.queryKey({ id }), next)
  }
  // Not waited for: on a bad connection it can take until that is back, and they couldn't type meanwhile.
  const onError = () => void queries.invalidateQueries(trpc.client.document.queryFilter({ id }))
  return { onSuccess, onError, scope: { id: `document-${id}` }, networkMode: 'always' as const }
}

/** What a part says, in order: "remove the second one" depends on it. */
const wording = (lines: Line[]) => JSON.stringify(lines.map((l) => [l.label, l.text]))

/** Keeps this document on the page while a form is open in it, or lets go of it. */
export type Hold = (view: Written | null) => void

/**
 * What the client says is wrong with one part. The server keeps their words
 * until the correction is made or they delete it.
 */
export function useCorrection(id: string, view: Written, part: Written['parts'][number], hold: Hold) {
  const step = useStep(id)
  const save = useMutation(trpc.client.saveCorrection.mutationOptions(step))
  const fix = useMutation(trpc.client.fixPart.mutationOptions(step))
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [missing, setMissing] = useState(false)
  /** The kept words the form started from, or last sent. */
  const [known, setKnown] = useState('')
  const [sent, setSent] = useState<{ id: string; words: string } | null>(null)
  /** What the part said when they started, then after any moves of theirs that are still being saved. */
  const [about, setAbout] = useState<string[]>([])
  /** What just happened, for a screen reader. Null until they put the form away. */
  const [said, setSaid] = useState<string | null>(null)
  /** How often what they sent has turned up in the document. It's then shown anew, and read from its top. */
  const [landed, setLanded] = useState(0)
  const which = { id, version: view.version, key: part.key, seen: part.draft }

  // The answer can be lost on the way back, on a phone that slept, though the correction was made.
  if (sent && view.made.includes(sent.id) && text.trim() === sent.words) {
    setSent(null)
    setOpen(false)
    setLanded(landed + 1)
    // Put away as not yet made, and now it is.
    setSaid(null)
  }
  useEffect(() => {
    if (open) return () => hold(null)
  }, [open, hold])
  useEffect(() => {
    // Not one that is being updated: held, it would never be done.
    if (open && !view.updating) hold(view)
  }, [open, view, hold])

  const { updating } = view
  // Not once they have typed on: another tab may be making what this one sent before.
  const mine = updating && updating.key === part.key && updating.words === sent?.words && text.trim() === sent.words
  const says = wording(part.lines)
  const moved = open && !about.includes(says)
  if (about.length > 1 && says === about.at(-1)) setAbout([says])

  const store = (draft: string, then: (next: ClientDocument) => void) => {
    fix.reset()
    save.reset()
    setKnown(draft)
    // Already sent as a correction, it may have been made, and then there is nothing to keep.
    save.mutate({ ...which, draft, sent: sent?.words === draft ? sent.id : undefined }, { onSuccess: then })
  }
  /** Signed off while they typed, so their words can't go anywhere from here. */
  const tooLate = open && view.signedOff
  const close = (words: string | null) => {
    setOpen(false)
    setSaid(words)
  }
  return {
    fix,
    save,
    open,
    /** The correction being made, to show instead of the page. Another tab's doesn't take away an open form. */
    underWay: fix.isPending ? { key: part.key, words: text } : !open || mine ? updating : null,
    /** The part was rewritten while they typed. */
    moved,
    /** They moved the lines themselves, which is no surprise to them. */
    reordered: (lines: Line[]) => {
      if (open && !moved) setAbout([...about, wording(lines)])
    },
    text,
    setText,
    missing,
    said,
    landed,
    /** Drops what was said on putting the form away, once that is old news. */
    forget: () => setSaid(null),
    draft: part.draft,
    /** Words kept from another tab, which sending these would replace. */
    other: part.draft !== known && part.draft !== text.trim() ? part.draft : '',
    tooLate,
    /** The server won't keep their words, and may never, so they need another way out. */
    stuck: tooLate || (open && Boolean(errorCode(save.error))),
    error: tooLate ? undefined : ((open ? why(fix.error) : undefined) ?? why(save.error)),
    start: () => {
      fix.reset()
      save.reset()
      setSent(null)
      setText(part.draft)
      setKnown(part.draft)
      setAbout([wording(part.lines)])
      setMissing(false)
      setSaid(null)
      setOpen(true)
    },
    /** Puts the form away, or leaves the page, once the words are safe. An empty form changes nothing. */
    putAway: (then?: () => void) => {
      if (!open) return then?.()
      const words = text.trim()
      const done = (next?: ClientDocument) => {
        // What was sent before may turn out to have been made, and then nothing is kept.
        const made = next?.stage === 'written' && sent?.words === words && next.made.includes(sent.id)
        close(made ? null : words && 'Your correction is kept for later.')
        then?.()
      }
      if (words) return store(words, done)
      save.reset()
      done()
    },
    /** Puts the form away without its words. What was kept before stays kept. */
    abandon: () => {
      fix.reset()
      save.reset()
      close('What you typed wasn’t saved.')
    },
    remove: () => store('', () => close('Your correction is deleted.')),
    send: (then?: () => void) => {
      const words = text.trim()
      if (!words) return setMissing(true)
      setMissing(false)
      save.reset()
      setKnown(words)
      const again = sent?.words === words ? sent : { id: crypto.randomUUID(), words }
      setSent(again)
      fix.mutate(
        { ...which, correction: words, sent: again.id, revision: part.revision },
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
  ownerName,
  action,
  disabled = false,
  send,
}: {
  correction: Correction
  ownerName: string
  /** What the button that sends it says. */
  action: string
  disabled?: boolean
  send: () => void
}) {
  const { text, setText, missing, moved, other, fix, save, putAway, tooLate, stuck, abandon } = correction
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
          readOnly={save.isPending || tooLate}
          aria-invalid={missing || undefined}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      {missing && (
        <p role="alert" className="text-sm leading-5 text-destructive">
          Say what should change.
        </p>
      )}
      {tooLate && (
        <p role="alert" className="leading-6">
          {ownerName} has signed this off, so your correction can’t be added. You can still copy it and send it to{' '}
          {ownerName}.
        </p>
      )}
      {moved && !tooLate && (
        <p role="status" className="leading-6">
          This part has changed since you started typing. Check that your correction still fits.
        </p>
      )}
      {other && <Kept title="Also kept, maybe from another tab" words={other} />}
      {!tooLate && (
        <>
          <Button type="submit" disabled={disabled || save.isPending}>
            {fix.isError ? 'Try again' : action}
          </Button>
          <Button type="button" variant="link" disabled={save.isPending} onClick={() => putAway()}>
            {save.isPending ? 'Saving…' : text.trim() ? 'Finish this later' : 'Cancel'}
          </Button>
        </>
      )}
      {stuck && (
        <Button type="button" variant="link" onClick={abandon}>
          Close without saving
        </Button>
      )}
    </form>
  )
}

function Kept({ title, words }: { title: string; words: string }) {
  return (
    <div className="rounded-control bg-note px-4.5 py-3.5">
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
