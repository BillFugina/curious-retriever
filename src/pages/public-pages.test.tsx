import { QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { queryClient, trpc } from '@/lib/trpc'
import { Landing } from '@/pages/landing'
import { Try } from '@/pages/try'

/** A page's words, as a stranger reads them. */
function words(Page: () => React.ReactNode, status: { open: boolean; full: boolean; ownerName: string }) {
  queryClient.setQueryData(trpc.trial.status.queryKey(), status)
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Page />
      </MemoryRouter>
    </QueryClientProvider>,
  ).replace(/<[^>]+>/g, '')
}

const on = { open: true, full: false, ownerName: 'Jordan' }
const off = { ...on, open: false }

describe('the front page', () => {
  afterEach(() => queryClient.clear())

  it('says what a try takes while trials are on', () => {
    expect(words(Landing, on)).toContain(
      'A free try is about 8 questions and takes under 10 minutes. You’ll need an email address.',
    )
  })

  it('offers no try while they are off', () => {
    const page = words(Landing, off)
    expect(page).toContain('Trials are closed right now.')
    expect(page).not.toContain('free try')
  })
})

describe('the trial page', () => {
  afterEach(() => queryClient.clear())

  it('says who made it, what a try gives and what an invitation changes', () => {
    const page = words(Try, on)
    expect(page).toContain('Curious Retriever is made by Bill Fugina, a software architect and developer.')
    expect(page).toContain('About 8 questions, under 10 minutes.')
    expect(page).toContain('You get a one-page summary, and can ask Jordan for an invitation.')
    expect(page).toContain(
      'If Jordan invites you, the full interview picks up from your answers and ends in a complete write-up of what you need built.',
    )
  })

  it('reads well before the owner has given a name', () => {
    expect(words(Try, { ...on, ownerName: 'the owner' })).toContain('If the owner invites you, the full interview')
  })

  it('makes no offer while trials are off or used up for the day', () => {
    for (const [status, title] of [
      [off, 'Trials are closed right now'],
      [{ ...on, full: true }, 'No more tries today'],
    ] as const) {
      const page = words(Try, status)
      expect(page).toContain(title)
      expect(page).not.toContain('invites you')
    }
  })
})
