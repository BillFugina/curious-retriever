import { useId, type ComponentProps, type FormEvent, type ReactNode } from 'react'
import retriever from '@/assets/retriever.svg'
import { Input } from '@/components/ui/input'

/** One centered column, phone first: a title, a plain explanation, then what to do. */
export function Screen({
  title,
  hint,
  action,
  above,
  wide,
  dog,
  children,
}: {
  /** On a laptop, room for two columns. */
  wide?: boolean
  /** The retriever beside the title: large to welcome, small to wait or finish. Never beside a question. */
  dog?: 'large' | 'small'
  title: string
  hint?: ReactNode
  /** A quiet link in the header, like "Sign out". */
  action?: ReactNode
  /** Sits over the title, like the interview's progress. */
  above?: ReactNode
  children?: ReactNode
}) {
  return (
    <main
      className={`mx-auto flex min-h-dvh w-full max-w-[640px] flex-col gap-4.5 px-5 pt-4 pb-6 ${wide ? 'lg:max-w-[1040px]' : ''}`}
    >
      <header className="flex min-h-11 items-center justify-between gap-4 text-base font-bold">
        <span className="flex items-center gap-2">
          <img src={retriever} alt="" width={36} height={36} className="size-9" />
          Curious Retriever
        </span>
        {action}
      </header>
      {above}
      <div className={above ? 'flex flex-col gap-3' : 'mt-8 flex flex-col gap-3'}>
        {dog && (
          <img
            src={retriever}
            alt=""
            width={224}
            height={228}
            className={dog === 'large' ? 'mb-2 h-auto w-44 md:w-56' : 'mb-1 h-auto w-28'}
          />
        )}
        <h1 className="text-[28px] leading-[34px] font-bold break-words md:text-4xl md:leading-[44px]">{title}</h1>
        {hint && <p className="leading-6 break-words text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </main>
  )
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
