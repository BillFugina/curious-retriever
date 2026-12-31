import { createContext, useContext, useId, useRef, type ComponentProps, type FormEvent, type ReactNode } from 'react'
import lockup from '@/assets/name-beside.svg'
import retriever from '@/assets/retriever.svg'
import { Input } from '@/components/ui/input'
import { useStartAtTop } from '@/lib/start-at-top'
import { cn } from '@/lib/utils'

/** A screen's heading and the plain explanation under it. */
export function Title({ title, hint }: { title: string; hint?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h1 className="text-[28px] leading-[34px] font-extrabold tracking-[-0.015em] break-words lg:text-[32px] lg:leading-[38px]">
        {title}
      </h1>
      {hint && <p className="leading-6 break-words text-muted-foreground">{hint}</p>}
    </div>
  )
}

/** Set inside a screen. A load problem within a page is drawn as a screen too, and only the outer one is watched. */
const Inside = createContext(false)

/** One centered column under the logo, phone first: a title, a plain explanation, then what to do. */
export function Screen({
  title,
  hint,
  action,
  above,
  beside,
  wide,
  dog,
  place = '',
  children,
}: {
  /** On a laptop, room for two columns. */
  wide?: boolean
  /** The retriever over the title: large to welcome, small to wait or finish. Never beside a question. */
  dog?: 'large' | 'small'
  /** Left out where the heading sits on a sheet, or the page draws its own. */
  title?: string
  hint?: ReactNode
  /** A quiet link in the header, like "Sign out". */
  action?: ReactNode
  /** Sits over the title, like the interview's progress. */
  above?: ReactNode
  /** The main button of a list, beside the title on a laptop and under it on a phone. */
  beside?: ReactNode
  /** Tells apart the screens shown at one address, so that moving between them starts at the top. */
  place?: string
  children?: ReactNode
}) {
  const main = useRef<HTMLElement>(null)
  const inside = useContext(Inside)
  // A bare title that doesn’t say which screen it is, is a page still loading.
  useStartAtTop(!inside && (place || hint || action || children) ? place : undefined, main)
  const heading = title !== undefined && <Title title={title} hint={hint} />
  const page = (
    <main ref={main} className="mx-auto flex min-h-dvh w-full max-w-[1080px] flex-col px-5 pt-3 pb-6">
      {/* The logo is one picture, so the dog and the name keep their sizes to each other everywhere. */}
      <header className="flex min-h-12 items-center justify-between gap-3.5 lg:min-h-32">
        <img
          src={lockup}
          alt="Curious Retriever"
          width={194}
          height={24}
          className="h-auto w-[194px] min-w-0 shrink lg:w-[800px]"
        />
        {action && (
          <div className="flex shrink-0 text-[15px] whitespace-nowrap lg:text-[22px] [&_a]:text-[length:inherit] [&_button]:text-[length:inherit]">
            {action}
          </div>
        )}
      </header>
      <div className={cn('mx-auto flex w-full max-w-[600px] flex-1 flex-col gap-4.5', wide && 'lg:max-w-[1040px]')}>
        {above && <div className="mt-2 flex flex-col gap-4.5">{above}</div>}
        {(heading || dog) && (
          <div className={cn('flex flex-col gap-3', !above && 'mt-4 lg:mt-6')}>
            {dog && (
              <img
                src={retriever}
                alt=""
                width={224}
                height={228}
                className={dog === 'large' ? 'mx-auto mb-2 h-auto w-50 lg:w-90' : 'mb-1 h-auto w-27.5'}
              />
            )}
            {beside ? (
              <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between lg:gap-8">
                {heading}
                <div className="flex shrink-0 flex-col lg:w-55">{beside}</div>
              </div>
            ) : (
              heading
            )}
          </div>
        )}
        {children}
      </div>
    </main>
  )
  return <Inside value>{page}</Inside>
}

/** A titled group within a long screen. */
export function Section({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <section className="mt-6 flex flex-col gap-4.5">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-bold">{title}</h2>
        {hint && <p className="leading-6 text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  )
}

export function Field({ label, ...props }: ComponentProps<'input'> & { label: string }) {
  const id = useId()
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-base font-bold">
        {label}
      </label>
      <Input id={id} required {...props} />
    </div>
  )
}

export function Form({ onSubmit, children }: { onSubmit: (data: FormData) => void; children: ReactNode }) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    onSubmit(new FormData(event.currentTarget))
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-4.5">
      {children}
    </form>
  )
}

/** Errors always come with words. */
export function ErrorNote({ message }: { message: string | null | undefined }) {
  if (!message) return null
  return (
    <p role="alert" className="rounded-control bg-destructive-surface p-4 leading-6 text-destructive">
      {message}
    </p>
  )
}
