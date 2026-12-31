import type { Line } from '../../server/parts'

/** How much something is wanted. Only these are set in capitals. */
const PRIORITY = /^(must|should|could) have$/i

/** Lines that follow one another under the same label, so it is said once. */
function grouped(lines: Line[]) {
  const groups: { label: string; lines: Line[] }[] = []
  for (const line of lines) {
    const last = groups.at(-1)
    if (last && last.label === line.label) last.lines.push(line)
    else groups.push({ label: line.label, lines: [line] })
  }
  return groups
}

/** One part of the document, as the client and the owner read it. */
export function PartLines({ lines }: { lines: Line[] }) {
  if (!lines.length) return <p className="leading-6 text-muted-foreground">Nothing was said about this.</p>
  return (
    <div className="flex flex-col gap-3">
      {grouped(lines).map((group, i) => (
        <div key={i} className="flex flex-col">
          {group.label && (
            <p
              className={`text-[13px] leading-5 font-extrabold text-link ${PRIORITY.test(group.label) ? 'uppercase' : ''}`}
            >
              {group.label}
            </p>
          )}
          <ul className="flex flex-col">
            {group.lines.map((line, j) => (
              <li
                key={j}
                className={`flex flex-col gap-0.5 break-words ${
                  line.changed ? 'border-l-4 border-ring bg-tint px-3 py-2.5' : 'border-line py-2.5 not-first:border-t'
                }`}
              >
                {line.changed && <span className="text-[13px] leading-5 font-extrabold text-link">New or changed</span>}
                <span className="leading-6">{line.text}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}
