import { useSyncExternalStore } from 'react'

// Tailwind's `lg`, so this and the styles change at the same width.
const QUERY = '(min-width: 64rem)'

function subscribe(changed: () => void) {
  const media = window.matchMedia(QUERY)
  media.addEventListener('change', changed)
  return () => media.removeEventListener('change', changed)
}

const matches = () => window.matchMedia(QUERY).matches

/** True on a screen with room for two columns. The tests draw on the server, so it reads the same there. */
export const useWide = () => useSyncExternalStore(subscribe, matches, matches)
