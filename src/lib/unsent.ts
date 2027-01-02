/**
 * Words typed and not sent yet, kept by this browser tab. They outlive a reload
 * and going Back. They go once they are sent, on signing out, and with the tab,
 * so none are left on a shared computer. The server isn't asked for anything.
 */
const PREFIX = 'unsent '

/** What was kept under this name, as it was given to `remember`. */
export function recall<T>(name: string): T | undefined {
  try {
    const kept = window.sessionStorage.getItem(PREFIX + name)
    return kept === null ? undefined : (JSON.parse(kept) as T)
  } catch {
    return undefined
  }
}

/** Keeps them, or lets go of them when there are none. */
export function remember(name: string, words: unknown) {
  try {
    if (words === undefined) window.sessionStorage.removeItem(PREFIX + name)
    else window.sessionStorage.setItem(PREFIX + name, JSON.stringify(words))
  } catch {
    // A browser can refuse, or be full. The words are still on the page.
  }
}

/** On signing out: the next person at this screen may be someone else. */
export function forgetAll() {
  try {
    for (const name of Object.keys(window.sessionStorage)) {
      if (name.startsWith(PREFIX)) window.sessionStorage.removeItem(name)
    }
  } catch {
    // Then nothing was kept either.
  }
}
