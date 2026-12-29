import { useState } from 'react'
import { Button } from '@/components/ui/button'

/** Two presses, so one slip doesn't lose something typed. */
export function Remove({ what, onRemove, disabled }: { what: string; onRemove: () => void; disabled: boolean }) {
  const [asked, setAsked] = useState(false)
  if (!asked) {
    return (
      <Button variant="link" aria-label={`Remove ${what}`} onClick={() => setAsked(true)}>
        Remove
      </Button>
    )
  }
  return (
    <span className="flex gap-4">
      <Button variant="link" className="text-destructive" autoFocus disabled={disabled} onClick={onRemove}>
        Yes, remove it
      </Button>
      <Button variant="link" onClick={() => setAsked(false)}>
        Keep it
      </Button>
    </span>
  )
}
