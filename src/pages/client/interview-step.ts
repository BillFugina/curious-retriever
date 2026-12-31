import { useMutationState } from '@tanstack/react-query'
import { why } from '@/lib/steps'
import { errorCode, queryClient, trpc } from '@/lib/trpc'
import type { View } from '@/pages/client/set-aside'

/** What the steps in an interview share. Each says what the page shows, and is refused if that is out of date. */

const shown = (id: string) => trpc.client.interview.queryKey({ id })
const scope = (id: string) => `interview-${id}`

export const show = (id: string, view: View) => void queryClient.setQueryData(shown(id), view)

export const revisionOf = (view: View | undefined) => (view && 'revision' in view ? view.revision : '')

/**
 * What a step goes with. Read as it is sent, not when it was pressed: the steps
 * go one at a time, and one before it may have changed what the page shows.
 */
export const at = (id: string) => ({ id, revision: revisionOf(queryClient.getQueryData(shown(id))) })

/**
 * Every step returns where the interview now stands, so the page just shows it.
 * They go one at a time, so words saved on the way elsewhere can't land after
 * newer ones. Without a connection they fail at once, rather than seem under way.
 */
export function useStep(id: string) {
  const onSuccess = (view: View) => show(id, view)
  // After a failure the server may have moved on anyway, so look again. Not waited for: that can take a while too.
  const onError = () => void queryClient.invalidateQueries({ queryKey: shown(id) })
  return { onSuccess, onError, scope: { id: scope(id) }, networkMode: 'always' as const }
}

export const isOutOfDate = (error: unknown) => errorCode(error) === 'PRECONDITION_FAILED'

/** What to say about a failed step beside where it was pressed. Nothing when the page was out of date. */
export const problemWith = (error: { message: string } | null) => (isOutOfDate(error) ? undefined : why(error))

/**
 * Said when the last step was refused because the page was out of date. It
 * belongs to no screen: by then the page may show another than was pressed on.
 */
export function useOutOfDate(id: string) {
  const errors = useMutationState({
    filters: { predicate: ({ options }) => options.scope?.id === scope(id) },
    select: ({ state }) => state.error,
  })
  const last = errors.at(-1)
  return last && isOutOfDate(last) ? last.message : undefined
}
