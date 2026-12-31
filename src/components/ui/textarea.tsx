import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      className={cn(
        'min-h-32 w-full rounded-control border-2 border-input bg-paper px-4 py-3 text-base leading-6',
        className,
      )}
      {...props}
    />
  )
}
