import { replaceEqualDeep } from '@tanstack/react-query'
import { errorCode } from '@/lib/trpc'

/** What the client's pages share: each step returns where things now stand, and when that was read. */

/** Whichever answer arrives last, the page keeps the one read last. For a query's `structuralSharing`. */
export function newer(shown: unknown, next: unknown) {
  const [a, b] = [shown, next] as [{ at: number } | undefined, { at: number }]
  return a && a.at > b.at ? a : replaceEqualDeep(a, b)
}

/** What to say about a failed step. Without a code, the server never answered. */
export const why = (error: { message: string } | null) =>
  error && !errorCode(error) ? 'That didn’t reach us. Check your connection, then try again.' : error?.message
