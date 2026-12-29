import type { TrialSummary } from '../../server/trial-limits'

/** A trial's one page, as the person who tried it and the owner both read it. */
export function SummaryCards({ summary }: { summary: TrialSummary }) {
  const cards: [string, string[]][] = [
    ['The problem', [summary.problem]],
    ['Who will use it', [summary.users]],
    ['What it must do', summary.mustDo],
    ['Still open', summary.open],
  ]
  return (
    <div className="flex flex-col gap-2">
      {cards
        .filter(([, lines]) => lines.length > 0)
        .map(([title, lines]) => (
          <section key={title} className="rounded-control bg-track/40 px-4 py-2.5 break-words">
            <h2 className="text-[13px] leading-5 font-extrabold text-link">{title}</h2>
            {lines.map((line) => (
              <p key={line} className="leading-6">
                {line}
              </p>
            ))}
          </section>
        ))}
    </div>
  )
}
