import { QueryClient } from '@tanstack/react-query'
import { createTRPCClient, httpBatchLink, isTRPCClientError } from '@trpc/client'
import { createTRPCOptionsProxy } from '@trpc/tanstack-react-query'
import superjson from 'superjson'
import type { AppRouter } from '../../server/router'

export function errorCode(error: unknown): string | undefined {
  return isTRPCClientError<AppRouter>(error) ? error.data?.code : undefined
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A refusal won't change on a second try.
      retry: (failures, error) => failures < 2 && [undefined, 'INTERNAL_SERVER_ERROR'].includes(errorCode(error)),
    },
  },
})

export const api = createTRPCClient<AppRouter>({
  links: [httpBatchLink({ url: '/api/trpc', transformer: superjson })],
})

export const trpc = createTRPCOptionsProxy<AppRouter>({ client: api, queryClient })
