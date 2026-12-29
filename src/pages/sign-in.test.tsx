import { QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { queryClient, trpc } from '@/lib/trpc'
import { LinkExpired } from '@/pages/sign-in'

const page = () =>
  renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <LinkExpired />
      </MemoryRouter>
    </QueryClientProvider>,
  )

describe('the expired-link page', () => {
  afterEach(() => queryClient.clear())

  it('offers a new link to someone signed out', () => {
    queryClient.setQueryData(trpc.me.queryKey(), null)
    expect(page()).toContain('This sign-in link has expired')
  })

  it('moves on when the person is already signed in', () => {
    // Navigate only moves in a browser. Here it renders nothing and says so.
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    queryClient.setQueryData(trpc.me.queryKey(), {
      email: 'rosa@example.com',
      role: 'client',
      twoFactorEnabled: false,
    } as never)
    expect(page()).toBe('')
  })
})
