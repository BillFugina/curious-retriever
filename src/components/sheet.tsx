import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * The paper the retriever carries: what someone answers or reads back sits on
 * it, with its rolled edge underneath. Sheets are never nested.
 */
export function Sheet({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className="w-full">
      <div
        className={cn(
          'mx-2 flex min-w-0 flex-col gap-4 rounded-t-[16px] border-[2.5px] border-b-0 border-foreground bg-paper px-4 pt-5 pb-5.5 lg:px-8 lg:py-7',
          className,
        )}
      >
        {children}
      </div>
      <div
        aria-hidden="true"
        className="h-4.5 rounded-t-[5px] rounded-b-[14px] border-[2.5px] border-foreground bg-tan"
      />
    </div>
  )
}

/** A sheet with nothing on it yet, and a line saying what is on its way. */
export function PendingSheet({ note }: { note: string }) {
  return (
    <Sheet>
      <div role="status" className="flex flex-col gap-3">
        <p className="text-muted-foreground">{note}</p>
        {['w-full', 'w-11/12', 'w-3/5'].map((width) => (
          <div key={width} className={`h-4 animate-pulse rounded-[5px] bg-track motion-reduce:animate-none ${width}`} />
        ))}
      </div>
    </Sheet>
  )
}
