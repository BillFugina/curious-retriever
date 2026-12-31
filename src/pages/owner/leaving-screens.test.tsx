// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createBrowserRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startOver } from '@/lib/start-at-top'
import { queryClient, trpc } from '@/lib/trpc'
import { Answer } from '@/pages/owner/answer'
import { Ask } from '@/pages/owner/ask'
import { Project } from '@/pages/owner/project'

const id = '00000000-0000-4000-8000-000000000000'
const topic = (ref: string, title: string) => ({ ref, title, status: 'covered', yours: false, records: [] })

const project = {
  project: { id, name: 'Bakery pre-orders', clientName: 'Rosa', clientEmail: 'rosa@example.com', about: '' },
  notes: [],
  topics: [],
  ownerName: 'Bill',
}
const interview = {
  stage: 'open',
  answered: 3,
  sessions: 2,
  lastAnsweredAt: new Date(),
  done: 2,
  total: 2,
  currentRef: null,
  topics: [topic('t1', 'The problem today'), topic('t2', 'Pickup times')],
  toSortOut: [{ ref: 'f2', kind: 'conflict', text: '40 loaves or 60?', priority: '', topic: 'Pickup times' }],
  waiting: [],
}

describe('leaving an owner’s screen that opens at its top', () => {
  let box: HTMLElement
  let root: Root
  // Newer browsers return a promise here. React must not take it for a cleanup function.
  const scrollTo = vi.fn(() => Promise.resolve())

  beforeEach(() => {
    startOver()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', () => new Promise(() => {}))
    vi.stubGlobal('scrollTo', scrollTo)
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    queryClient.setQueryData(trpc.owner.project.queryKey({ id }), project as never)
    queryClient.setQueryData(trpc.owner.interview.queryKey({ id }), interview as never)
    box = document.body.appendChild(document.createElement('div'))
    root = createRoot(box)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    box.remove()
    queryClient.clear()
    scrollTo.mockClear()
    vi.unstubAllGlobals()
  })

  /** Opens the page there, with the addresses of a real browser. */
  async function open(path: string) {
    window.history.replaceState(null, '', path)
    const router = createBrowserRouter([
      { path: '/projects/:id', element: <Project /> },
      { path: '/projects/:id/ask', element: <Ask /> },
      { path: '/projects/:id/answer/:ref', element: <Answer /> },
    ])
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      ),
    )
    return (to: string) => act(async () => router.navigate(to))
  }

  it.each([
    ['a topic', `/projects/${id}?tab=interview&topic=t1`, 'The problem today'],
    ['asking something', `/projects/${id}/ask`, 'Ask Rosa something'],
    ['answering it yourself', `/projects/${id}/answer/f2`, 'Answer it yourself'],
  ])('goes back to the interview from %s', async (_, path, title) => {
    const go = await open(`/projects/${id}?tab=interview`)
    await go(path)
    expect(box.querySelector('h1')?.textContent).toBe(title)
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)

    await go(`/projects/${id}?tab=interview`)
    expect(box.textContent).toContain('40 loaves or 60?')
    expect(box.textContent).toContain('of 2 topics done')
  })

  it('goes from one topic to another, starting each at its top', async () => {
    const go = await open(`/projects/${id}?tab=interview&topic=t1`)
    await go(`/projects/${id}?tab=interview&topic=t2`)
    expect(box.querySelector('h1')?.textContent).toBe('Pickup times')
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
  })
})
