import { useEffect, type RefObject } from 'react'

/** The screen that is up. Drawn again, as on a keystroke or a background refresh, it stays where it is. */
let up: string | null = null
/** They went back, so the browser keeps their place on the screen that brings. A press ends it too. */
let back = false

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => (back = true))
  window.addEventListener('click', () => (back = false), true)
}

/** As on a page just opened. */
export function startOver() {
  up = null
  back = false
}

/**
 * Moving on starts at the top of the new screen, with its heading under the
 * keyboard. `place` tells apart the screens at one address, and is left out
 * while there is nothing to show yet.
 */
export function useStartAtTop(place: string | undefined, within: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (place === undefined) return
    const screen = `${window.location.pathname} ${place}`
    if (screen === up) return
    const first = up === null
    const restored = back
    up = screen
    back = false
    // A page just opened is as the browser has it. In a box to type in, as after a correction that failed, they stay.
    if (first || restored || document.activeElement?.matches('input, textarea')) return
    window.scrollTo(0, 0)
    // A button the new screen put the keyboard on keeps it.
    if (document.activeElement && document.activeElement !== document.body) return
    const heading = within.current?.querySelector('h1')
    if (!heading) return
    heading.tabIndex = -1
    heading.focus({ preventScroll: true })
  })
}
