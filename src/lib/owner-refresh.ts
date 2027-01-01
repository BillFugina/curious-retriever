import { focusManager, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { trpc } from '@/lib/trpc'

/** Reload this project and the list after any change. */
export function useRefresh() {
  const queries = useQueryClient()
  return () =>
    Promise.all([
      queries.invalidateQueries(trpc.owner.project.queryFilter()),
      queries.invalidateQueries(trpc.owner.projects.queryFilter()),
      queries.invalidateQueries(trpc.owner.interview.queryFilter()),
    ])
}

/** How long an open project page goes before it looks again at what the client has done. */
export const LOOK_AGAIN_MS = 15_000

/**
 * Keeps a project's page current while its client can still change something. What the page shows
 * is read again together, so one part of it is never much older than the next.
 */
export function useKeepCurrent(id: string, live: boolean) {
  const queries = useQueryClient()
  useEffect(() => {
    if (!live) return
    const look = () => {
      // A hidden tab waits. Coming back to it looks straight away.
      if (!focusManager.isFocused()) return
      for (const shown of [
        trpc.owner.project.queryFilter({ id }),
        trpc.owner.interview.queryFilter({ id }),
        trpc.owner.transcript.queryFilter({ id }),
        trpc.owner.document.queryFilter({ id }),
      ]) {
        // Only what is on screen, and a read already under way is left to finish.
        void queries.refetchQueries({ ...shown, type: 'active' }, { cancelRefetch: false })
      }
    }
    const timer = setInterval(look, LOOK_AGAIN_MS)
    return () => clearInterval(timer)
  }, [queries, id, live])
}
