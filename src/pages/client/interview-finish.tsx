import { useMutation } from '@tanstack/react-query'
import { useState, type ComponentProps } from 'react'
import { ErrorNote } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/trpc'
import { at, problemWith, useStep } from '@/pages/client/interview-step'
import { howMany, type Question } from '@/pages/client/set-aside'

/** Every question still set aside, counting the one on screen if it is. */
export const waiting = ({ back, number, setAside }: Question) => [
  ...(back ? [number] : []),
  ...setAside.map((q) => q.number),
]

/** Ends it. Whatever is still set aside goes on record as open. */
export function Finish({
  id,
  children = 'Finish the interview',
  ...button
}: { id: string } & Pick<ComponentProps<typeof Button>, 'variant' | 'className' | 'autoFocus' | 'children'>) {
  const finish = useMutation({ ...useStep(id), mutationFn: () => api.client.finish.mutate(at(id)) })
  return (
    <>
      <ErrorNote message={problemWith(finish.error)} />
      <Button {...button} disabled={finish.isPending} onClick={() => finish.mutate()}>
        {finish.isPending ? 'One moment…' : children}
      </Button>
    </>
  )
}

/** Finishing without going back to what they set aside. */
export function LeaveOpen({ id, view }: { id: string; view: Question }) {
  const n = waiting(view).length
  return (
    <>
      <Finish id={id} variant="link" className="text-destructive">
        {n === 1 ? 'Leave it open and finish' : 'Leave them open and finish'}
      </Finish>
      <p className="text-center text-sm leading-5 text-muted-foreground">
        Anything you typed or attached for {n === 1 ? 'it' : 'them'} is deleted, not sent.
      </p>
    </>
  )
}

/** Two presses, because it can't be undone. */
export function FinishEarly({ id, view, goThrough }: { id: string; view: Question; goThrough: () => void }) {
  const { trial, ownerName, back } = view
  const [asked, setAsked] = useState(false)
  const n = waiting(view).length
  const keepGoing = (
    <Button variant="link" onClick={() => setAsked(false)}>
      Keep going
    </Button>
  )

  return (
    <div className="mt-4 flex flex-col items-center gap-2 text-center">
      {asked && n > 0 ? (
        <>
          <p className="leading-6">
            End the interview? {howMany(n)} you set aside {n === 1 ? 'is' : 'are'} still waiting.
          </p>
          {!back && (
            <Button variant="outline" autoFocus onClick={goThrough}>
              {n === 1 ? 'Go back to it first' : 'Go through them first'}
            </Button>
          )}
          <LeaveOpen id={id} view={view} />
          {keepGoing}
        </>
      ) : asked ? (
        <>
          <p className="leading-6">
            {trial
              ? 'Stop here? There are no more questions after this. You’ll see what we heard.'
              : `End the interview? There are no more questions after this. You’ll check what we wrote before ${ownerName} does.`}
          </p>
          <span className="flex gap-4">
            <Finish id={id} variant="link" className="text-destructive" autoFocus>
              Yes, I’m done
            </Finish>
            {keepGoing}
          </span>
        </>
      ) : (
        <Button variant="link" className="font-semibold text-muted-foreground" onClick={() => setAsked(true)}>
          I’m done with the interview
        </Button>
      )}
    </div>
  )
}
