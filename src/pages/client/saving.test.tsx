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
import type { Next } from '../../../server/agent/state'

const id = '00000000-0000-4000-8000-000000000000'
/** A step the server has been asked for, and not yet replied to. */
type Step = {
  step: string
  input: unknown
  reply: (data: unknown) => Promise<void>
  /** No reply comes, or one saying the page was out of date. */
  fail: (how?: 'out of date') => Promise<void>
}

describe('an answer on its way', () => {
  let box: HTMLElement
  let root: Root
  let number: number
  let back: '' | 'covered'
  let trial: boolean
  let next: Next
  let reads: number
  /** What the server has for the question, how often that changed, and whether it can be reached to look. */
  let draft: string
  let choice: string
  let changes: number
  let offline: boolean
  let steps: Step[]

  const view = (): View => ({
    at: ++reads,
    stage: 'question',
    ownerName: 'Bill',
    clientName: 'Bob',
    projectName: 'Orders',
    kind: 'new',
    round: 1,
    trial,
    number,
    question: number === 1 ? 'How do orders arrive?' : 'Who answers the phone?',
    why: '',
    choices: number === 1 ? ['By phone'] : [],
    draft,
    choice,
    files: [],
    returned: false,
    next,
    recap: [],
    progress: { done: 0, total: 12, current: trial ? '' : 'Orders' },
    back,
    setAside: [],
    revision: `r${changes}`,
  })
  const data = (values: unknown[]) =>
    new Response(JSON.stringify(values.map((value) => ({ result: { data: superjson.serialize(value) } }))))
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

  const server = async (url: string, init?: RequestInit) => {
    const names = new URL(url, 'http://localhost').pathname.split('/').pop()!.split(',')
    if (!init?.body) {
      if (offline) throw new TypeError('Failed to fetch')
      return data(names.map((name) => (name === 'me' ? { email: 'bob@example.com', role: 'client' } : view())))
    }
    const input = superjson.deserialize(JSON.parse(String(init.body))[0])
    return new Promise<Response>((resolve, reject) => {
      const then = async (end: () => void) =>
        act(async () => {
          end()
          await settle()
        })
      steps.push({
        step: names[0]!,
        input,
        reply: (value) => then(() => resolve(data([value]))),
        fail: (how) =>
          then(() => {
            if (!how) return reject(new TypeError('Failed to fetch'))
            const data = { code: 'PRECONDITION_FAILED' }
            const error = superjson.serialize({ message: 'This page was out of date.', code: -32012, data })
            resolve(new Response(JSON.stringify([{ error }]), { status: 412 }))
          }),
      })
    })
  }

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', server)
    vi.stubGlobal('scrollTo', () => {})
    number = 1
    back = ''
    trial = false
    next = 'question'
    reads = 0
    draft = ''
    choice = ''
    changes = 0
    offline = false
    steps = []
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
    await vi.waitFor(() => act(async () => expect(box.textContent).not.toContain('One moment')))
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    box.remove()
    queryClient.clear()
    vi.unstubAllGlobals()
  })

  const press = async (name: string) => {
    const found = [...box.querySelectorAll('button')].find((b) => b.textContent === name)
    if (!found) throw new Error(`No “${name}” in: ${box.textContent}`)
    await act(async () => {
      found.click()
      await settle()
    })
  }
  const field = () => box.querySelector('textarea')!
  const send = async (words = 'Mostly', button = 'Next question') => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), words)
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
    await press(button)
  }
  const lookAgain = () =>
    act(async () => {
      await queryClient.invalidateQueries()
      await settle()
    })
  const asked = () => steps.map((s) => s.step)
  const last = () => steps.at(-1)!
  const saysSaved = () => box.textContent!.includes('Your answer, saved')
  const saysSending = () => box.textContent!.includes('Sending your answer…')
  /** The words are stored, whatever is sent back for them. */
  const keeps = async () => {
    const input = last().input as { draft: string; choice: string }
    draft = input.draft
    choice = input.choice
    changes++
    await last().reply(view())
  }
  const moveOn = async () => {
    number = 2
    draft = ''
    choice = ''
    changes++
    await last().reply(view())
  }

  it('is called saved only once the server has stored it, and then sent', async () => {
    await press('By phone')
    await send()
    expect(saysSending()).toBe(true)
    expect(saysSaved()).toBe(false)
    expect(steps).toMatchObject([{ step: 'client.keep' }])
    expect(last().input).toEqual({ id, revision: 'r0', question: 1, draft: 'Mostly', choice: 'By phone' })
    // There is nothing to press again.
    expect(box.querySelector('button')).toBeNull()

    await keeps()
    expect(saysSaved()).toBe(true)
    expect(saysSending()).toBe(false)
    expect(asked()).toEqual(['client.keep', 'client.answer'])
    // It sends what was just stored, and nothing stored since.
    expect(last().input).toEqual({ id, revision: 'r1', question: 1, skipped: false })
    await moveOn()
    expect(box.textContent).toContain('Who answers the phone?')
  })

  it.each([
    ['fails', undefined, 'That didn’t send. Your answer is still here.'],
    ['is refused', 'out of date' as const, 'This page was out of date.'],
  ])('isn’t sent when saving it %s, and can be sent again', async (_, how, says) => {
    await press('By phone')
    await send()
    await last().fail(how)
    expect(asked()).toEqual(['client.keep'])
    expect(saysSaved()).toBe(false)
    expect(box.textContent).toContain(says)
    expect(field().value).toBe('Mostly')

    await press('Try again')
    await keeps()
    await moveOn()
    expect(box.textContent).toContain('Who answers the phone?')
    expect(asked()).toEqual(['client.keep', 'client.keep', 'client.answer'])
  })

  it('keeps its words when it fails after that, and doesn’t take that try’s word for the next', async () => {
    offline = true
    await send()
    await keeps()
    expect(saysSaved()).toBe(true)
    await last().fail()
    expect(box.textContent).toContain('That didn’t send. Your answer is still here.')
    expect(field().value).toBe('Mostly')

    await press('Try again')
    expect(saysSending()).toBe(true)
    expect(saysSaved()).toBe(false)
    // The page couldn't look again, but it knows what became of its own words.
    expect(last().input).toMatchObject({ revision: 'r1' })
  })

  it('stays on its way when the page was open so long that the interview has paused', async () => {
    await send()
    await last().reply({ ...view(), stage: 'paused' })
    expect(saysSaved()).toBe(true)
    expect(asked()).toEqual(['client.keep', 'client.answer'])
  })

  it('shows the words that went, whatever another tab keeps meanwhile', async () => {
    draft = 'Mostly'
    await lookAgain()
    await press('Next question')
    await keeps()
    draft = 'Something else'
    await lookAgain()
    expect(box.textContent).toContain('Mostly')
    expect(box.textContent).not.toContain('Something else')
    expect(saysSaved()).toBe(true)
  })

  it('doesn’t call a try saved while it waits behind another step', async () => {
    await send()
    await keeps()
    await last().fail()
    await press('I’m done with the interview')
    await press('Yes, I’m done')
    await press('Try again')
    expect(asked()).toEqual(['client.keep', 'client.answer', 'client.finish'])
    expect(saysSending()).toBe(true)
    expect(saysSaved()).toBe(false)
  })

  it('isn’t called an answer, saved or sent, when the question is set aside', async () => {
    await press('By phone')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), 'Half typed')
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
    await press('Not sure, come back to this')
    expect(box.textContent).toContain('Setting this aside')
    expect(saysSending()).toBe(false)
    expect(saysSaved()).toBe(false)
    await keeps()
    expect(saysSaved()).toBe(false)
    expect(last()).toMatchObject({ step: 'client.answer', input: { revision: 'r1', question: 1, skipped: true } })
  })

  it('is written up when it is a trial’s last, but not if that is set aside', async () => {
    trial = true
    next = 'summary'
    await lookAgain()
    expect(box.querySelector('[role=progressbar]')!.getAttribute('aria-label')).toBe('Questions')
    expect(box.textContent).toContain('Question 1 of 12')

    // It comes straight back, so the page stays as it is meanwhile.
    await press('Not sure, come back to this')
    expect(box.textContent).not.toContain('Writing up what we heard…')
    expect(field().readOnly).toBe(true)
    await last().fail()

    await send('Mostly', 'Finish')
    expect(box.textContent).toContain('Writing up what we heard…')
    expect(box.textContent).not.toContain('next question')
  })

  it('has the next question on its way otherwise', async () => {
    expect(box.querySelector('[role=progressbar]')!.getAttribute('aria-label')).toBe('Topics covered')
    expect(box.textContent).toContain('Topic 1 of 12: Orders')
    await send()
    expect(box.textContent).toContain('Your next question is on its way.')
    expect(box.textContent).not.toContain('Writing up')
  })
})
