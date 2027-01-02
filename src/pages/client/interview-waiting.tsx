import { Screen } from '@/components/screen'
import { PendingSheet } from '@/components/sheet'
import type { Next } from '../../../server/agent/state'

/** For what takes a while. `sending` is the answer on its way, and `saved` that the server has it. */
export function Waiting({
  next,
  sending,
  saved,
  aside,
}: {
  next: Exclude<Next, 'moment'>
  sending?: string
  saved?: boolean
  aside?: string
}) {
  const [title, note] =
    next === 'summary'
      ? ['One moment…', 'Writing up what we heard…']
      : ['Fetching your next question…', 'Your next question is on its way.']
  return (
    <Screen place="waiting" title={title} dog="small">
      {sending && (
        <div className="rounded-control bg-note px-4.5 py-3.5">
          <p aria-live="polite" className="text-sm text-muted-foreground">
            {saved ? 'Your answer, saved' : 'Sending your answer…'}
          </p>
          <p className="max-h-40 overflow-y-auto font-semibold break-words whitespace-pre-wrap">{sending}</p>
        </div>
      )}
      {aside && (
        <div className="rounded-control bg-note px-4.5 py-3.5">
          <p className="text-sm text-muted-foreground">Setting this aside</p>
          <p className="max-h-40 overflow-y-auto font-semibold break-words">{aside}</p>
        </div>
      )}
      <PendingSheet note={note} />
    </Screen>
  )
}
