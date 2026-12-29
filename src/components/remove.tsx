import { useState } from 'react'
import { Button } from '@/components/ui/button'

/** Two presses, so one slip doesn't lose something typed. */
export function Remove({
  what,
  onRemove,
  disabled,
  label = 'Remove',
  confirm = 'Yes, remove it',
}: {
  what: string
  onRemove: () => void
  disabled: boolean
  label?: string
  confirm?: string
}) {
  const [asked, setAsked] = useState(false)
  if (!asked) {
    return (
      <Button variant="link" aria-label={`${label} ${what}`} onClick={() => setAsked(true)}>
        {label}
      </Button>
    )
  }
  return (
    <span className="flex gap-4">
      <Button variant="link" className="text-destructive" autoFocus disabled={disabled} onClick={onRemove}>
        {confirm}
      </Button>
      <Button variant="link" onClick={() => setAsked(false)}>
        Keep it
      </Button>
    </span>
  )
}
