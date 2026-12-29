import type { FormEvent } from 'react'

/** A form's own submit handler, without the browser's reload. */
export const submitting = (submit: () => Promise<void>) => (event: FormEvent) => {
  event.preventDefault()
  void submit()
}
