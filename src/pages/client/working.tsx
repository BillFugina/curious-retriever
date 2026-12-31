import { Screen } from '@/components/screen'
import { PendingSheet } from '@/components/sheet'

/** Shown while the writer is at work, with what was said kept on screen. */
export function Working({ title, note, saved }: { title: string; note: string; saved?: string }) {
  return (
    <Screen place={title} title={title} dog="small">
      {saved && (
        <div className="rounded-control bg-note px-4 py-3.5">
          <p className="text-sm text-muted-foreground">What you said</p>
          <p className="max-h-40 overflow-y-auto font-semibold break-words whitespace-pre-wrap">{saved}</p>
        </div>
      )}
      <PendingSheet note={note} />
    </Screen>
  )
}
