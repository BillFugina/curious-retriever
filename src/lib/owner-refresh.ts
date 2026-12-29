import { useQueryClient } from '@tanstack/react-query'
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
