import { useEffect } from 'react'

/** For a screen that opens from far down a list. Starts at its top again whenever `shown` changes. */
export function useStartAtTop(shown?: string) {
  useEffect(() => {
    // The braces matter: some browsers return a promise here, and React would call it on leaving.
    window.scrollTo(0, 0)
  }, [shown])
}
