const words = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

/** "2 hours ago", "yesterday". */
export function ago(date: Date, now = new Date()): string {
  const minutes = Math.round((now.getTime() - date.getTime()) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return words.format(-minutes, 'minute')
  const hours = Math.round(minutes / 60)
  if (hours < 24) return words.format(-hours, 'hour')
  return words.format(-daysBetween(date, now), 'day')
}

/** Whole calendar days, so last night is "yesterday". */
function daysBetween(from: Date, to: Date) {
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  return Math.round((midnight(to) - midnight(from)) / 86_400_000)
}

/** The day something happened: "today", "yesterday", "3 days ago". */
export const dayAgo = (date: Date, now = new Date()) => words.format(-daysBetween(date, now), 'day')
