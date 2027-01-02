import { useEffect, useRef, type RefObject } from 'react'

/** The screen that is up. Drawn again, as on a keystroke or a background refresh, it stays where it is. */
let up: string | null = null
/** Its address, without what follows a #. */
let at = ''
const address = () => window.location.pathname + window.location.search
/** They went back, so the browser keeps their place on the screen that brings. A press ends it too. */
let back = false

if (typeof window !== 'undefined') {
  // A link to a spot on the same page says it went back too, and hasn't.
  window.addEventListener('popstate', () => (back = address() !== at))
  window.addEventListener('click', () => (back = false), true)
}

/** As on a page just opened. */
export function startOver() {
  up = null
  at = ''
  back = false
}

/** To the top of what replaced what they were reading, with its heading under the keyboard. */
function toTop(heading: HTMLElement | null | undefined) {
  // In a box to type in, as after a correction that failed, they stay.
  if (document.activeElement?.matches('input, textarea')) return
  window.scrollTo(0, 0)
  // A button the new screen put the keyboard on keeps it.
  if (document.activeElement && document.activeElement !== document.body) return
  if (!heading) return
  heading.tabIndex = -1
  heading.focus({ preventScroll: true })
}

/**
 * Moving on starts at the top of the new screen, with its heading under the
 * keyboard. `place` tells apart the screens at one address, and is left out
 * while there is nothing to show yet.
 */
export function useStartAtTop(place: string | undefined, within: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (place === undefined) return
    at = address()
    const restored = back
    back = false
    const screen = `${window.location.pathname} ${place}`
    if (screen === up) return
    const first = up === null
    up = screen
    // A page just opened is as the browser has it.
    if (first || restored) return
    toTop(within.current?.querySelector('h1'))
  })
}

/**
 * The same for the steps within one screen, which keeps its heading: each
 * starts at the top, at its own, unless they went back to it. `step` is left
 * out while loading.
 */
export function useStepAtTop(step: string | undefined, within: RefObject<HTMLElement | null>) {
  const last = useRef<string>(undefined)
  useEffect(() => {
    if (step === undefined) return
    const before = last.current
    last.current = step
    // The screen around it forgets they went back, but only after this.
    if (before !== undefined && before !== step && !back) toTop(within.current?.querySelector('h2'))
  })
}
