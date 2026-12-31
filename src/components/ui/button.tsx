import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

const buttonVariants = cva(
  'inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-control text-center disabled:cursor-default disabled:opacity-60',
  {
    variants: {
      variant: {
        // One per screen.
        default:
          'h-13 w-full bg-primary px-5 text-[17px] font-extrabold text-primary-foreground shadow-button-edge enabled:active:translate-y-0.5 enabled:active:shadow-button-pressed [a&]:active:translate-y-0.5 [a&]:active:shadow-button-pressed',
        // A second way in, beside one that matters more.
        outline: 'min-h-13 w-full border-2 border-input px-5 text-[17px] font-extrabold text-link',
        // Every other action is link-colored text.
        link: 'px-1 text-base font-bold text-link underline-offset-4 hover:underline',
      },
    },
    defaultVariants: { variant: 'default' },
  },
)

export function Button({
  className,
  variant,
  asChild = false,
  ...props
}: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'button'
  return <Comp className={cn(buttonVariants({ variant }), className)} {...props} />
}
