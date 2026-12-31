import { useEffect } from 'react'

/** For a screen that opens from far down a list. Starts at its top again whenever `shown` changes. */
export function useStartAtTop(shown?: string) {
  useEffect(() => window.scrollTo(0, 0), [shown])
}
