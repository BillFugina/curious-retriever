import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      className={cn(
        'h-13 w-full rounded-control border-2 border-input bg-background px-4 text-base outline-none focus-visible:ring-3 focus-visible:ring-ring',
        className,
      )}
      {...props}
    />
  )
}
