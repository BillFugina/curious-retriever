import type { inferRouterOutputs } from '@trpc/server'
import { useEffect, useRef } from 'react'
import { Link, useLocation } from 'react-router'
import { Button } from '@/components/ui/button'
import { Requirements } from '@/pages/owner/requirements'
import type { AppRouter } from '../../../server/router'

export type Interview = inferRouterOutputs<AppRouter>['owner']['interview']
export type Topic = Interview['topics'][number]
type Kind = Topic['records'][number]

/** What the Add a question screen starts from. */
export interface AskAbout {
  topic?: string
  text?: string
}

const PRIORITY = { must: 'Must have', should: 'Should have', could: 'Could have', '': 'Requirement' } as const

function label({ kind, priority }: Kind) {
  if (kind === 'requirement') return PRIORITY[priority]
  if (kind === 'answer') return 'Answer'
  if (kind === 'conflict') return 'Answers disagree'
  if (kind === 'skipped') return 'Why it was skipped'
  return 'Open question'
}

const STATUS = { todo: 'Not yet', active: 'Started', covered: 'Covered', open: 'Left open', skipped: 'Skipped' }

const talking = (topic: Topic, interview: Interview) => topic.ref === interview.currentRef

export const statusOf = (topic: Topic, interview: Interview) =>
  talking(topic, interview) ? 'Talking about it' : STATUS[topic.status]

function Bar({ done, total }: { done: number; total: number }) {
  return (
    <div className="flex flex-col gap-2">
      <div
        role="progressbar"
        aria-label="Topics done"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        className="flex h-2 gap-1 overflow-hidden rounded-full"
      >
        {/* One piece a topic, until there are too many to tell apart. */}
        {total <= 24 ? (
          Array.from({ length: total }, (_, i) => (
            <div key={i} className={`h-full flex-1 rounded-full ${i < done ? 'bg-ring' : 'bg-track'}`} />
          ))
        ) : (
          <div className="h-full w-full bg-track">
            <div className="h-full bg-ring" style={{ width: `${(done / total) * 100}%` }} />
          </div>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {done} of {total} topics done
      </p>
    </div>
  )
}

function ToSortOut({ id, interview, who }: { id: string; interview: Interview; who: string }) {
  // Set by the answer screen on the way back, so the item that went isn't a mystery.
  const answered = (useLocation().state as { answered?: boolean } | null)?.answered
  const saved = answered && (
    <p role="status" className="leading-6 font-bold">
      Your answer is saved.
    </p>
  )
  if (!interview.toSortOut.length) return saved || null
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="text-lg font-bold">To sort out</h2>
      {saved}
      <ul className="flex flex-col gap-2.5">
        {interview.toSortOut.map((item) => (
          <li key={item.ref} className="rounded-control border-[1.5px] border-line bg-paper px-4 pt-3 pb-1">
            <span className="text-sm font-extrabold text-link">{label(item)}</span>
            <p className="pt-1 leading-6 break-words">{item.text}</p>
            <div className="flex flex-wrap gap-x-7">
              <Button variant="link" asChild>
                <Link to={`/projects/${id}/answer/${item.ref}`} aria-label={`Answer it yourself: ${item.text}`}>
                  Answer it
                </Link>
              </Button>
              <Button variant="link" asChild>
                <Link
                  to={`/projects/${id}/ask`}
                  state={{ topic: item.topic, text: item.text.slice(0, 500) } satisfies AskAbout}
                  aria-label={`Ask ${who} about: ${item.text}`}
                >
                  Ask {who}
                </Link>
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Records({ topic }: { topic: Topic }) {
  if (!topic.records.length) return <p className="leading-6 text-muted-foreground">Nothing noted yet.</p>
  return (
    <ul className="flex flex-col">
      {topic.records.map((record) => (
        <li key={record.ref} className="flex flex-col gap-0.5 border-t border-line py-2.5">
          <span className="text-sm font-extrabold text-link">{label(record)}</span>
          <span className="leading-6 break-words">{record.text}</span>
        </li>
      ))}
    </ul>
  )
}

function Topics({ interview, selected }: { interview: Interview; selected?: string }) {
  return (
    <section className="flex flex-col gap-1">
      <h2 className="text-lg font-bold">Topics</h2>
      <ul>
        {interview.topics.map((topic) => (
          <li key={topic.ref} className="border-b border-line">
            <Link
              to={{ search: `?tab=interview&topic=${topic.ref}` }}
              aria-current={topic.ref === selected ? 'true' : undefined}
              className={`flex min-h-12 scroll-mb-32 items-center justify-between gap-3 rounded-sm py-2 ${topic.ref === selected ? 'bg-note px-3' : ''}`}
            >
              <span className="min-w-0 leading-6 font-semibold break-words">{topic.title}</span>
              <span
                className={`shrink-0 text-sm ${talking(topic, interview) ? 'font-extrabold text-link' : 'text-muted-foreground'}`}
              >
                {statusOf(topic, interview)} <span aria-hidden="true">›</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** One topic and what has been noted under it. */
export function TopicDetail({ id, topic }: { id: string; topic: Topic }) {
  return (
    <>
      <Records topic={topic} />
      <Button variant="link" className="self-start" asChild>
        <Link to={`/projects/${id}/ask`} state={{ topic: topic.title } satisfies AskAbout}>
          Ask about this topic
        </Link>
      </Button>
    </>
  )
}

/** How the interview is going, what needs sorting out, and the way to add a question. */
export function Overview({
  id,
  interview,
  who,
  wide,
  selected,
}: {
  id: string
  interview: Interview
  who: string
  wide: boolean
  /** The topic picked from the list, shown under it on a laptop. */
  selected?: Topic
}) {
  const detail = useRef<HTMLDivElement>(null)
  // On a laptop the list is long, so bring what was picked into view.
  const picked = selected?.ref
  useEffect(() => {
    if (picked) detail.current?.scrollIntoView({ block: 'nearest' })
  }, [picked])

  const shown = selected ?? interview.topics.find((t) => t.ref === interview.currentRef)
  const waiting = interview.waiting.length

  const main = (
    <div className="flex min-w-0 flex-col gap-4.5">
      <Bar done={interview.done} total={interview.total} />
      <Requirements id={id} />
      <ToSortOut id={id} interview={interview} who={who} />
      {!wide && <Topics interview={interview} />}
      <div className="sticky bottom-0 mt-auto flex flex-col gap-1 bg-background pt-2 pb-2 lg:static">
        <Button variant={interview.stage === 'finished' ? 'link' : 'default'} asChild>
          <Link to={`/projects/${id}/ask`}>Add a question</Link>
        </Button>
        {waiting > 0 && (
          <Button variant="link" asChild>
            <Link to={`/projects/${id}/ask`}>
              {waiting === 1 ? '1 question' : `${waiting} questions`} waiting to be asked
            </Link>
          </Button>
        )}
      </div>
    </div>
  )

  if (!wide) return <div className="flex flex-1 flex-col">{main}</div>
  return (
    <div className="grid grid-cols-[440px_minmax(0,1fr)] items-start gap-12">
      {main}
      <div className="flex flex-col gap-4.5">
        <Topics interview={interview} selected={shown?.ref} />
        {shown && (
          <div
            ref={detail}
            className="flex scroll-mb-6 flex-col gap-2 rounded-control border-[1.5px] border-line bg-paper px-4 py-3.5"
          >
            <h3 className="font-bold break-words">{shown.title}, so far</h3>
            <TopicDetail id={id} topic={shown} />
          </div>
        )}
      </div>
    </div>
  )
}
