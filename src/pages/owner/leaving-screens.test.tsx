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
import { Example } from '@/pages/example'
import { Home } from '@/pages/home'
import { Connect } from '@/pages/connect'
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
      { path: '/', element: <Home /> },
      { path: '/connect', element: <Connect /> },
      { path: '/example', element: <Example /> },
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

  const press = (name: string) =>
    act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent === name)!.click())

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

  /** Sets what the server last said, as a refresh in the background would. */
  const hears = (key: readonly unknown[], data: unknown) =>
    act(async () => {
      queryClient.setQueryData(key, data as never)
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  const arrived = (title: string) => {
    expect(box.querySelector('h1')?.textContent).toBe(title)
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
    expect(document.activeElement).toBe(box.querySelector('h1'))
  }

  it('starts at the top when a question is settled elsewhere while they are answering it', async () => {
    await open(`/projects/${id}/answer/f2`)
    await hears(trpc.owner.interview.queryKey({ id }), { ...interview, toSortOut: [] })
    arrived('That one is settled')
  })

  it('starts at the top when their second step turns out to be set up elsewhere', async () => {
    const owner = { email: 'bill@example.com', role: 'owner', twoFactorEnabled: false }
    queryClient.setQueryData(trpc.me.queryKey(), owner as never)
    // The app is already known, so nothing is asked about it.
    queryClient.setQueryDefaults(['oauth-public-client'], { staleTime: Infinity })
    queryClient.setQueryData(['oauth-public-client', 'c1'], { client_name: 'Claude' })
    await open('/connect?client_id=c1&sig=s')
    await hears(trpc.me.queryKey(), { ...owner, twoFactorEnabled: true })
    arrived('Let Claude work for you?')
  })

  it('starts at the top when they turn out to have signed in elsewhere', async () => {
    queryClient.setQueryData(trpc.me.queryKey(), null as never)
    await open('/')
    queryClient.setQueryData(trpc.owner.projects.queryKey(), [] as never)
    await hears(trpc.me.queryKey(), { email: 'bill@example.com', role: 'owner', twoFactorEnabled: true })
    arrived('Your projects')
  })

  const app = {
    pasted: 'An ordering page.',
    repo: null,
    files: [],
    summary: { lines: [], mismatches: [] },
    checkedAt: null,
    shared: false,
    canRead: true,
    reading: false,
    revision: 1,
  }
  const theApp = () => trpc.owner.app.queryKey({ id })
  /** A step keeps the project's heading, so it's read from its own. */
  const atStep = (title: string) => {
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
    expect(document.activeElement?.textContent).toBe(title)
    scrollTo.mockClear()
  }

  it('starts another tab of the example at its top', async () => {
    await open('/example')
    await press('The document')
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
  })

  it('starts each step of “The app” tab at its top, under that step’s heading', async () => {
    queryClient.setQueryData(trpc.owner.project.queryKey({ id }), {
      ...project,
      project: { ...project.project, kind: 'changes' },
    } as never)
    await open(`/projects/${id}?tab=app`)
    // Nothing moves while it loads, or when it arrives.
    await hears(theApp(), app)
    expect(box.textContent).toContain('What it does today')
    expect(scrollTo).not.toHaveBeenCalled()

    await press('Change what you gave')
    atStep('What is there today?')
    await press('Back to the summary')
    atStep('What it does today')
    await hears(theApp(), { ...app, reading: true })
    atStep('Reading what you gave')
    await hears(theApp(), app)
    atStep('What it does today')
    // The same step drawn again stays where it is.
    await hears(theApp(), { ...app, checkedAt: new Date() })
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('shows the summary once a reading begun before a reload is done, not the form it began from', async () => {
    queryClient.setQueryData(trpc.owner.project.queryKey({ id }), {
      ...project,
      project: { ...project.project, kind: 'changes' },
    } as never)
    queryClient.setQueryData(theApp(), { ...app, reading: true } as never)
    await open(`/projects/${id}?tab=app&step=change`)
    expect(box.textContent).toContain('Reading what you gave')
    expect(window.location.search).toBe('?tab=app')
    await hears(theApp(), app)
    expect(box.textContent).toContain('What it does today')
  })
})
