import { Screen } from '@/components/screen'

/** Shown while the writer is at work, with what was said kept on screen. */
export function Working({ title, note, saved }: { title: string; note: string; saved?: string }) {
  return (
    <Screen title={title} dog="small">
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
