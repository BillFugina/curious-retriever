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
/** A step the server has been asked for, and not yet replied to. */
type Step = {
  step: string
  input: unknown
  reply: (data: unknown) => Promise<void>
  /** No reply comes, or one saying there is no such step. */
  fail: (how?: 'missing') => Promise<void>
}

describe('an answer on its way', () => {
  let box: HTMLElement
  let root: Root
  let number: number
  let back: '' | 'covered'
  let reads: number
  /** The draft the server has for the question, the answers it shows, and whether it can be reached to look. */
  let draft: string
  let latest: { number: number; answer: string }[]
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
    trial: false,
    number,
    question: number === 1 ? 'How do orders arrive?' : 'Who answers the phone?',
    why: '',
    choices: number === 1 ? ['By phone'] : [],
    draft,
    choice: '',
    files: [],
    returned: false,
    recap: [],
    progress: { done: 0, total: 12, current: 'Orders' },
    back,
    setAside: [],
    latest,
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
            const error = superjson.serialize({ message: 'No such step', code: -32004, data: { code: 'NOT_FOUND' } })
            resolve(new Response(JSON.stringify([{ error }]), { status: 404 }))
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
    reads = 0
    draft = ''
    latest = []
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
  const send = async (words = 'Mostly') => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), words)
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
    await press('Next question')
  }
  const asked = () => steps.map((s) => s.step)
  const last = () => steps.at(-1)!
  const saysSaved = () => box.textContent!.includes('Your answer, saved')
  const saysSending = () => box.textContent!.includes('Sending your answer…')
  /** What `answer` was given, which should be just what `save` was. */
  const sentAsSaved = () => {
    const [save, answer] = steps.slice(-2)
    expect(answer!.input).toEqual(save!.input)
    expect(answer!.input).toMatchObject({ answer: { text: 'Mostly', choice: 'By phone', skipped: false } })
  }
  const moveOn = async () => {
    number = 2
    await last().reply(view())
  }

  it('is called saved only once the server has stored it, and then sent', async () => {
    await press('By phone')
    await send()
    expect(saysSending()).toBe(true)
    expect(saysSaved()).toBe(false)
    expect(asked()).toEqual(['client.save'])
    expect(last().input).toEqual({
      id,
      answer: { question: 1, text: 'Mostly', choice: 'By phone', skipped: false, files: [] },
    })
    // There is nothing to press again.
    expect(box.querySelector('button')).toBeNull()

    await last().reply(true)
    expect(saysSaved()).toBe(true)
    expect(saysSending()).toBe(false)
    expect(asked()).toEqual(['client.save', 'client.answer'])
    await moveOn()
    expect(box.textContent).toContain('Who answers the phone?')
  })

  it('isn’t called saved when the server didn’t keep it', async () => {
    await press('By phone')
    await send()
    await last().reply(false)
    expect(asked()).toEqual(['client.save', 'client.answer'])
    sentAsSaved()
    expect(saysSaved()).toBe(false)
    expect(saysSending()).toBe(true)
  })

  it('is never called saved when it fails before that, and can be sent again', async () => {
    await press('By phone')
    await send()
    await last().fail()
    expect(saysSaved()).toBe(false)
    sentAsSaved()
    await last().fail()
    expect(box.textContent).toContain('That didn’t send. Your answer is still here.')
    expect(field().value).toBe('Mostly')

    await press('Try again')
    await last().reply(true)
    await moveOn()
    expect(box.textContent).toContain('Who answers the phone?')
    expect(asked()).toEqual(['client.save', 'client.answer', 'client.save', 'client.answer'])
  })

  it('keeps its words when it fails after that, and doesn’t take that try’s word for the next', async () => {
    await send()
    await last().reply(true)
    expect(saysSaved()).toBe(true)
    await last().fail()
    expect(box.textContent).toContain('That didn’t send. Your answer is still here.')
    expect(field().value).toBe('Mostly')

    await press('Try again')
    expect(saysSending()).toBe(true)
    expect(saysSaved()).toBe(false)
  })

  it('shows the words that went, whatever another tab keeps meanwhile', async () => {
    const refetch = () =>
      act(async () => {
        await queryClient.invalidateQueries()
        await settle()
      })
    draft = 'Mostly'
    await refetch()
    await press('Next question')
    await last().reply(true)
    draft = 'Something else'
    await refetch()
    expect(box.textContent).toContain('Mostly')
    expect(box.textContent).not.toContain('Something else')
    expect(saysSaved()).toBe(true)
    // It fails: the box has what they sent, not what the other tab kept.
    await last().fail()
    expect(field().value).toBe('Mostly')
  })

  it('still shows words that were refused because another tab answered first', async () => {
    await send()
    await last().reply(true)
    draft = 'Mostly'
    await act(async () => {
      await queryClient.invalidateQueries()
      await settle()
    })
    number = 2
    draft = ''
    await last().fail()
    expect(box.textContent).toContain('This wasn’t sent.')
    expect(box.textContent).toContain('Mostly')
  })

  it('doesn’t call a try saved while it waits behind another step', async () => {
    await send()
    await last().reply(true)
    await last().fail()
    await press('I’m done with the interview')
    await press('Yes, I’m done')
    await press('Try again')
    expect(asked()).toEqual(['client.save', 'client.answer', 'client.finish'])
    expect(saysSending()).toBe(true)
    expect(saysSaved()).toBe(false)
  })

  it('isn’t called unsent when a look had shown it arrived before the reply was lost', async () => {
    await send()
    await last().reply(true)
    number = 2
    latest = [{ number: 1, answer: 'Mostly' }]
    await act(async () => {
      await queryClient.invalidateQueries()
      await settle()
    })
    offline = true
    await last().fail()
    expect(box.textContent).toContain('Who answers the phone?')
    expect(box.textContent).not.toContain('This wasn’t sent.')
  })

  it('doesn’t put back what was sent over what has been typed since', async () => {
    const lookAgain = () =>
      act(async () => {
        await queryClient.invalidateQueries()
        await settle()
      })
    const type = (words: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), words)
        field().dispatchEvent(new Event('input', { bubbles: true }))
      })
    await type('Forty')
    await press('Not sure, come back to this')
    // It went through, and a look shows it come back at the end before the reply does.
    draft = 'Forty'
    back = 'covered'
    await lookAgain()
    await type('Fifty')
    await last().fail()
    expect(field().value).toBe('Fifty')
  })

  it('is sent all the same by a server that can’t save it first', async () => {
    await press('By phone')
    await send()
    await last().fail('missing')
    expect(asked()).toEqual(['client.save', 'client.answer'])
    sentAsSaved()
    expect(saysSending()).toBe(true)
    await moveOn()
    expect(box.textContent).toContain('Who answers the phone?')
  })

  it('isn’t saved first when a question is set aside, which sends none', async () => {
    await press('By phone')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), 'Half typed')
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
    await press('Not sure, come back to this')
    expect(box.textContent).toContain('Setting this aside')
    expect(saysSending()).toBe(false)
    expect(saysSaved()).toBe(false)
    expect(asked()).toEqual(['client.answer'])
  })
})
