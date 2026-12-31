// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import superjson from 'superjson'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { queryClient } from '@/lib/trpc'
import { Interview } from '@/pages/client/interview'
import type { View } from '@/pages/client/set-aside'

const id = '00000000-0000-4000-8000-000000000000'
type Stored = { draft: string; choice: string; answer: string | null }
const nothing: Stored = { draft: '', choice: '', answer: null }

describe('an answer on its way', () => {
  let box: HTMLElement
  let root: Root
  /** What the server has for the question. */
  let stored: Stored
  /** Looks at it that fail, or aren't answered. */
  let looking: 'fine' | 'broken' | 'slow'
  let looks: number
  let answers: number
  /** Ends the step under way: with the next question, or cut off. */
  let finish: (how?: 'lost') => Promise<void>
  let number: number

  const view = (): View => ({
    at: ++reads,
    stage: 'question',
    ownerName: 'Bill',
    clientName: 'Bob',
    projectName: 'Orders',
    kind: 'new',
    round: 1,
    trial: false,
    number,
    question: number === 1 ? 'How do orders arrive?' : 'Who answers the phone?',
    why: '',
    choices: number === 1 ? ['By phone'] : [],
    draft: '',
    choice: '',
    files: [],
    returned: false,
    recap: [],
    progress: { done: 0, total: 12, current: 'Orders' },
    back: '',
    setAside: [],
    latest: [],
  })
  let reads: number
  const data = (names: string[], of: (name: string) => unknown) =>
    new Response(JSON.stringify(names.map((name) => ({ result: { data: superjson.serialize(of(name)) } }))))

  const server = async (url: string, init?: RequestInit) => {
    const steps = new URL(url, 'http://localhost').pathname.split('/').pop()!.split(',')
    if (init?.body) {
      if (steps[0] === 'client.answer') answers++
      return new Promise<Response>((resolve, reject) => {
        finish = async (how) => {
          await act(async () => {
            if (how === 'lost') reject(new TypeError('Failed to fetch'))
            else {
              number = 2
              resolve(data(steps, view))
            }
            await vi.advanceTimersByTimeAsync(10)
          })
        }
      })
    }
    if (steps[0] === 'client.stored') {
      looks++
      if (looking === 'broken') throw new TypeError('Failed to fetch')
      if (looking === 'slow') return new Promise<Response>(() => {})
    }
    const pages: Record<string, () => unknown> = {
      me: () => ({ email: 'bob@example.com', role: 'client' }),
      'client.interview': view,
      // As it is when the look is made, not when the reply is read.
      'client.stored': () => ({ ...stored }),
    }
    return data(steps, (name) => pages[name]!())
  }

  const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', server)
    vi.stubGlobal('scrollTo', () => {})
    stored = { ...nothing }
    looking = 'fine'
    looks = answers = reads = 0
    number = 1
    box = document.body.appendChild(document.createElement('div'))
    root = createRoot(box)
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[`/${id}`]}>
            <Routes>
              <Route path="/:id" element={<Interview />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      ),
    )
    await later(10)
    await later(10)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    box.remove()
    queryClient.clear()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const button = (name: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === name)
  const press = async (name: string) => {
    const found = button(name)
    if (!found) throw new Error(`No “${name}” in: ${box.textContent}`)
    await act(async () => {
      found.click()
      await vi.advanceTimersByTimeAsync(10)
    })
  }
  const type = (words: string) =>
    act(async () => {
      const field = box.querySelector('textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const saysSaved = () => box.textContent!.includes('Your answer, saved')
  const saysSending = () => box.textContent!.includes('Sending your answer…')
  const send = async (words = 'Mostly') => {
    await type(words)
    await press('Next question')
  }

  it('is called saved only once the server has it', async () => {
    await press('By phone')
    await send()
    expect(saysSending()).toBe(true)
    await later(2500)
    expect(looks).toBeGreaterThan(1)
    expect(saysSaved()).toBe(false)

    stored = { ...nothing, draft: 'Mostly', choice: 'By phone' }
    await later(1000)
    expect(saysSaved()).toBe(true)
    expect(saysSending()).toBe(false)
    // Once is enough.
    const had = looks
    await later(5000)
    expect(looks).toBe(had)
    // There is nothing to press again.
    expect(box.querySelector('button[type="submit"]')).toBeNull()
    expect(answers).toBe(1)
    await finish()
    expect(box.textContent).toContain('Who answers the phone?')
  })

  it('is known by what was answered, once that is all there is', async () => {
    await press('By phone')
    await send()
    stored = { ...nothing, answer: 'By phone\n\nMostly' }
    await later(1000)
    expect(saysSaved()).toBe(true)
  })

  it('isn’t called saved because something else is stored', async () => {
    await send()
    stored = { ...nothing, draft: 'Mostly not', answer: null }
    await later(2500)
    expect(saysSaved()).toBe(false)
  })

  it('is never called saved when it fails on the way, and can be sent again', async () => {
    await send()
    await later(1500)
    expect(saysSaved()).toBe(false)
    await finish('lost')
    expect(box.textContent).toContain('That didn’t send. Your answer is still here.')
    expect(box.querySelector('textarea')!.value).toBe('Mostly')

    await press('Try again')
    expect(saysSending()).toBe(true)
    await finish()
    expect(box.textContent).toContain('Who answers the phone?')
    expect(answers).toBe(2)
  })

  it('doesn’t take an earlier try’s word for it', async () => {
    await send()
    stored = { ...nothing, draft: 'Mostly' }
    await later(1000)
    expect(saysSaved()).toBe(true)
    await finish('lost')
    expect(box.querySelector('textarea')!.value).toBe('Mostly')

    looking = 'slow'
    await press('Try again')
    expect(saysSending()).toBe(true)
    expect(saysSaved()).toBe(false)
  })

  it('gives up looking after a while, and stays neutral', async () => {
    await send()
    await later(32_000)
    const had = looks
    await later(60_000)
    expect(looks).toBe(had)
    expect(saysSending()).toBe(true)
  })

  it('goes on as before when looking fails', async () => {
    looking = 'broken'
    await send()
    await later(2500)
    expect(saysSending()).toBe(true)
    await finish()
    expect(box.textContent).toContain('Who answers the phone?')
  })

  it('isn’t looked for when a question is set aside, which sends none', async () => {
    await press('Not sure, come back to this')
    await later(2500)
    expect(box.textContent).toContain('Setting this aside')
    expect(looks).toBe(0)
  })
})
