import type { Line } from '../../server/parts'

/** One part of the document, as the client and the owner read it. */
export function PartLines({ lines }: { lines: Line[] }) {
  if (!lines.length) return <p className="leading-6 text-muted-foreground">Nothing was said about this.</p>
  return (
    <ul className="flex flex-col rounded-control bg-track/40 px-4 py-1">
      {lines.map((line, i) => (
        <li key={i} className="flex flex-col gap-0.5 border-track py-2.5 break-words not-first:border-t">
          {(line.label || line.changed) && (
            <span className="text-[13px] leading-5 font-extrabold text-link">
              {[line.label, line.changed && 'New or changed'].filter(Boolean).join(' · ')}
            </span>
          )}
          <span className="leading-6">{line.text}</span>
        </li>
      ))}
    </ul>
  )
}
