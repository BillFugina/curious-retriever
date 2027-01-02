import { useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router'
import { PartLines } from '@/components/part-lines'
import { Screen } from '@/components/screen'
import { Sheet } from '@/components/sheet'
import { Button } from '@/components/ui/button'
import { trpc } from '@/lib/trpc'
import { EXAMPLE_INTERVIEW, EXAMPLE_PARTS } from '@/pages/example-data'
import { PART_KEYS, partTitle } from '../../server/parts'

const TABS = { interview: 'The interview', document: 'The document' } as const
type Tab = keyof typeof TABS

/** A read-only sample, written by hand about an invented client. It costs nothing to show. */
export function Example() {
  const [search, setSearch] = useSearchParams()
  const tab: Tab = search.get('tab') === 'document' ? 'document' : 'interview'
  const trial = useQuery(trpc.trial.status.queryOptions())

  return (
    <Screen
      place={`example ${tab}`}
      title="Rosa’s bakery orders"
      hint="An invented client. Read the interview, or what came out of it."
      above={
        <p className="self-start rounded-full bg-idle px-3 py-1 text-[13px] font-extrabold">
          Example. Nothing here is real.
        </p>
      }
      action={
        <Button variant="link" asChild>
          <Link to="/">Back</Link>
        </Button>
      }
    >
      <div role="group" aria-label="What to read" className="grid grid-cols-2 border-b border-line">
        {(Object.keys(TABS) as Tab[]).map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={key === tab}
            onClick={() => key !== tab && setSearch({ tab: key })}
            className="min-h-11 cursor-pointer border-b-3 border-transparent font-semibold text-muted-foreground aria-pressed:border-ring aria-pressed:font-extrabold aria-pressed:text-foreground"
          >
            {TABS[key]}
          </button>
        ))}
      </div>
      <div className="flex flex-col gap-4.5">
        {tab === 'interview' ? (
          <ul className="flex flex-col">
            {EXAMPLE_INTERVIEW.map(([question, answer]) => (
              <li key={question} className="flex flex-col gap-1.5 border-b border-line py-3">
                <h2 className="leading-6 font-extrabold">{question}</h2>
                <p className="leading-6 text-muted-foreground">{answer}</p>
              </li>
            ))}
          </ul>
        ) : (
          <Sheet className="gap-6">
            {PART_KEYS.map((key) => (
              <section key={key} className="flex flex-col gap-2">
                <h2 className="text-lg font-bold">{partTitle(key)}</h2>
                <PartLines lines={EXAMPLE_PARTS[key]} />
              </section>
            ))}
          </Sheet>
        )}
      </div>
      {trial.data?.open && (
        <Button asChild>
          <Link to="/try">Try it with your own idea</Link>
        </Button>
      )}
    </Screen>
  )
}
