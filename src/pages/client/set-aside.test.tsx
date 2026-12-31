// @vitest-environment jsdom
import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import superjson from 'superjson'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startOver } from '@/lib/start-at-top'
import { queryClient } from '@/lib/trpc'
import { Interview } from '@/pages/client/interview'
import type { Asked, View } from '@/pages/client/set-aside'
import { nextAfter } from '../../../server/agent/state'
import { TRIAL_QUESTIONS } from '../../../server/trial-limits'

const id = '00000000-0000-4000-8000-000000000000'
type Stored = Asked & { is: 'open' | 'aside' | 'settled'; answer: string }
const asked = (number: number, question: string, choices: string[] = []): Stored => ({
  number,
  question,
  why: '',
  choices,
  draft: '',
  choice: '',
  files: [],
  returned: false,
  next: 'moment',
  is: 'open',
  answer: '',
})

type Input = { revision?: string; question?: number; draft?: string; choice?: string; skipped?: boolean }

describe('a question the client sets aside', () => {
  let box: HTMLElement
  let root: Root
  /** The interview as the server has it. */
  let questions: Stored[]
  let back: '' | 'covered' | 'stopped'
  let stage: 'question' | 'paused' | 'finished'
  let trial: boolean
  let reads: number
  /** The steps the server says no to, and those whose answer gets lost after it did them. */
  let refused: string[]
  let lost: string[]
  let sent: { step: string; input: Input }[]

  const q = (number: number) => questions.find((e) => e.number === number)!
  /** Like the real one, it changes with anything the page shows of the questions, whoever changed it. */
  const revision = () => JSON.stringify([stage === 'finished', back, questions])
  const view = (): View => {
    const names = { ownerName: 'Bill', clientName: 'Bob', projectName: 'Orders', kind: 'new', round: 1 } as const
    const base = { ...names, at: ++reads, trial }
    if (stage === 'finished') return { ...base, stage, closing: 'All done, Bob.' }
    if (stage === 'paused') return { ...base, stage, revision: revision() }
    const aside = questions.filter((e) => e.is === 'aside')
    const shown = back ? aside.shift()! : questions.find((e) => e.is === 'open')!
    const progress = trial
      ? { done: shown.number - 1, total: TRIAL_QUESTIONS, current: '' }
      : { done: 0, total: 12, current: 'Orders' }
    const next = nextAfter(shown.number, { trial, back, others: aside.length })
    return { ...base, ...shown, next, stage, revision: revision(), recap: [], progress, back, setAside: aside }
  }
  /** Once the last one is settled there is nothing more to ask. */
  const wrapUp = () => {
    if (back && !questions.some((e) => e.is === 'aside')) stage = 'finished'
  }

  /** Answers the way the server does, without one. */
  const server = async (url: string, init?: RequestInit) => {
    const steps = new URL(url, 'http://localhost').pathname.split('/').pop()!.split(',')
    const step = steps[0]!
    const no = (message: string, code = 'BAD_REQUEST') => {
      const error = superjson.serialize({ message, code: -32603, data: { code } })
      return new Response(JSON.stringify(steps.map(() => ({ error }))), { status: 400 })
    }
    const pages: Record<string, () => unknown> = {
      me: () => ({ email: 'bob@example.com', role: 'client' }),
      'client.interview': view,
      'client.document': () => ({ ownerName: 'Bill', kind: 'new', at: ++reads, stage: 'unwritten' }),
    }
    if (!init?.body) {
      const data = steps.map((name) => ({ result: { data: superjson.serialize(pages[name]?.()) } }))
      return new Response(JSON.stringify(data))
    }
    const input = superjson.deserialize<Input>(JSON.parse(String(init.body))[0])
    sent.push({ step, input })
    if (refused.includes(step)) return no('That didn’t work.')
    const mine = questions.find((e) => e.number === input.question && e.is !== 'settled')
    if ((step !== 'client.start' && input.revision !== revision()) || (input.question && !mine)) {
      return no('This page was out of date.', 'PRECONDITION_FAILED')
    }
    if (step === 'client.keep') Object.assign(mine!, { draft: input.draft, choice: input.choice })
    if (step === 'client.answer' && input.skipped) mine!.is = 'aside'
    if (step === 'client.answer' && !input.skipped) {
      Object.assign(mine!, { is: 'settled', answer: [mine!.choice, mine!.draft].filter(Boolean).join('\n\n') })
      wrapUp()
    }
    if (step === 'client.leaveOpen') {
      Object.assign(mine!, { is: 'settled', answer: 'Left open' })
      wrapUp()
    }
    if (step === 'client.pause') stage = 'paused'
    if (step === 'client.start') stage = 'question'
    if (step === 'client.finish') stage = 'finished'
    const data = JSON.stringify([{ result: { data: superjson.serialize(view()) } }])
    if (lost.includes(step)) throw new TypeError('Failed to fetch')
    return new Response(data)
  }

  beforeEach(() => {
    questions = [
      asked(1, 'How do orders arrive?', ['By phone', 'By email']),
      asked(2, 'Who answers the phone?'),
      asked(3, 'How many on a Saturday?'),
      asked(4, 'What goes wrong?'),
    ]
    back = ''
    stage = 'question'
    trial = false
    reads = 0
    refused = []
    lost = []
    sent = []
    startOver()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', server)
    vi.stubGlobal('scrollTo', () => {})
    box = document.body.appendChild(document.createElement('div'))
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    box.remove()
    queryClient.clear()
    onlineManager.setOnline(true)
    vi.unstubAllGlobals()
  })

  /** Opens the page as if for the first time, like a reload or another day. */
  const visit = async () => {
    if (box.childNodes.length) await act(async () => root.unmount())
    queryClient.clear()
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
  }
  const button = (name: string | RegExp) =>
    [...box.querySelectorAll('button')].find((b) =>
      typeof name === 'string' ? b.textContent === name : name.test(b.textContent!),
    )
  const press = async (name: string | RegExp) => {
    const found = button(name)
    if (!found) throw new Error(`No “${name}” in: ${box.textContent}`)
    await act(async () => {
      found.click()
      // The answer has to come within the same act: React can lose an update that falls between two.
      // The first time a heading is given the keyboard here takes about 10 ms by itself.
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
  }
  const heading = () => box.querySelector('h1')!.textContent
  const field = () => box.querySelector('textarea')!
  const type = (words: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), words)
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
  /** What coming back to the tab does. */
  const refetch = () =>
    act(async () => {
      await queryClient.invalidateQueries()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  /** Sets the first question aside with an option and some words, and is at the second. */
  const oneAside = async () => {
    await visit()
    await press('By phone')
    await type('About forty')
    await press('Not sure, come back to this')
    expect(heading()).toBe('Who answers the phone?')
  }

  it('can be opened from the list and answered, without losing the current draft', async () => {
    await oneAside()
    expect(sent.map((s) => [s.step, s.input])).toMatchObject([
      ['client.keep', { question: 1, draft: 'About forty', choice: 'By phone' }],
      ['client.answer', { question: 1, skipped: true }],
    ])
    await type('Bob does')
    await press('Set aside (1)')
    expect(box.textContent).toContain('By phone · About forty')

    await press(/How do orders arrive/)
    expect(heading()).toBe('How do orders arrive?')
    expect(field().value).toBe('About forty')
    expect(button('By phone')!.getAttribute('aria-pressed')).toBe('true')
    expect(button('Not sure, come back to this')).toBeUndefined()
    await type('About fifty')
    await press('Back to my question')
    expect(heading()).toBe('Who answers the phone?')
    expect(field().value).toBe('Bob does')

    // Both were kept on the way, so a reload changes nothing.
    await visit()
    expect(field().value).toBe('Bob does')
    await press('Set aside (1)')
    await press(/How do orders arrive/)
    await press('Send answer')
    expect(q(1).answer).toBe('By phone\n\nAbout fifty')
    expect(heading()).toBe('Who answers the phone?')
    expect(field().value).toBe('Bob does')
    expect(button(/Set aside/)).toBeUndefined()
  })

  it('isn’t sent by the main button after setting it aside failed', async () => {
    refused = ['client.answer']
    await visit()
    await type('About forty')
    await press('Not sure, come back to this')
    expect(box.textContent).toContain('What you typed is still here.')
    expect(field().value).toBe('About forty')
    expect(button('Next question')).toBeDefined()
    expect(button('Try again')).toBeUndefined()
  })

  it('comes back at the end, and can be left open after a second press', async () => {
    await oneAside()
    await press('Not sure, come back to this')
    back = 'covered'
    await refetch()
    expect(heading()).toBe('How do orders arrive?')
    expect(box.textContent).toContain('Back to what you set aside. 1 more after this one.')
    expect(button(/^Set aside/)).toBeUndefined()

    await press('I still don’t know')
    expect(sent.filter((s) => s.step === 'client.leaveOpen')).toHaveLength(0)
    await press('Keep it')
    expect(field().value).toBe('About forty')
    await press('I still don’t know')
    await press('Yes, leave it open')
    expect(q(1).answer).toBe('Left open')
    expect(heading()).toBe('Who answers the phone?')
    expect(box.textContent).toContain('This is the last one.')

    // Nothing here to delete, so one press will do.
    await press('I still don’t know')
    expect(sent.at(-1)).toMatchObject({ step: 'client.leaveOpen', input: { question: 2 } })
    expect(stage).toBe('finished')
  })

  it('starts each one that comes back at its top, with no waiting screen between them', async () => {
    const scrollTo = vi.fn()
    vi.stubGlobal('scrollTo', scrollTo)
    await oneAside()
    await press('Not sure, come back to this')
    back = 'covered'
    await refetch()
    expect(heading()).toBe('How do orders arrive?')
    scrollTo.mockClear()
    await press('Send answer')
    expect(heading()).toBe('Who answers the phone?')
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
    expect(document.activeElement).toBe(box.querySelector('h1'))
  })

  it('is counted when they finish early, and can be gone through first', async () => {
    await oneAside()
    await press('Not sure, come back to this')
    await type('Eighty')
    await press('I’m done with the interview')
    expect(box.textContent).toContain('2 questions you set aside are still waiting.')
    await press('Go through them first')
    expect(heading()).toBe('How do orders arrive?')
    await press('Send answer')
    expect(heading()).toBe('Who answers the phone?')
    await press('I still don’t know')
    expect(heading()).toBe('That’s everything you set aside')
    await press('Keep going with the questions')
    expect(field().value).toBe('Eighty')
    expect(stage).toBe('question')
  })

  it('can be left open when they finish early', async () => {
    await oneAside()
    await press('I’m done with the interview')
    expect(box.textContent).toContain('1 question you set aside is still waiting.')
    await press('Leave it open and finish')
    expect(sent.at(-1)!.step).toBe('client.finish')
    expect(stage).toBe('finished')
  })

  it('is up to them when they asked the interviewer to stop', async () => {
    await oneAside()
    back = 'stopped'
    await refetch()
    expect(heading()).toBe('Before you finish')
    // Two presses, the second told what it deletes.
    await press('Finish without it')
    expect(box.textContent).toContain('Anything you typed or attached for it is deleted, not sent.')
    expect(button('Leave it open and finish')).toBeDefined()
    await press('Go back to it')
    expect(field().value).toBe('About forty')
  })

  it('can’t be changed or sent while it is being saved or a file is on its way', async () => {
    let arrive = () => {}
    const slow = () => {
      const wait = new Promise<void>((resolve) => (arrive = resolve))
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (init?.body) await wait
        return server(url, init)
      })
    }
    const arrives = () =>
      act(async () => {
        arrive()
        await new Promise((resolve) => setTimeout(resolve, 10))
      })
    const locked = () => [field().readOnly, button('By phone')!.disabled, button('Next question')!.disabled]
    await visit()
    await type('About forty')
    slow()
    const input = box.querySelector<HTMLInputElement>('input[type=file]')!
    Object.defineProperty(input, 'files', { value: [new File(['flour'], 'slip.csv')], configurable: true })
    await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })))
    // Already while the file is being read here, before it is sent.
    expect(locked()).toEqual([true, true, true])
    await vi.waitFor(() => act(async () => expect(box.textContent).toContain('Attaching…')))
    await arrives()
    await vi.waitFor(() => act(async () => expect(locked()).toEqual([false, false, false])))

    slow()
    await press('Save and exit')
    expect(locked()).toEqual([true, true, true])
    await arrives()
    expect(heading()).toBe('Your answers are saved')
  })

  it('can’t be left while its answer is being sent, so nothing newer is typed over it', async () => {
    await oneAside()
    await press('Set aside (1)')
    await press(/How do orders arrive/)
    let arrive = () => {}
    const wait = new Promise<void>((resolve) => (arrive = resolve))
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      await wait
      return server(url, init)
    })
    await press('Send answer')
    expect(button('Back to my question')!.disabled).toBe(true)
    await act(async () => {
      arrive()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(heading()).toBe('Who answers the phone?')
  })

  it('can be left open after its words are taken out here, once they say so', async () => {
    await oneAside()
    await press('Set aside (1)')
    await press(/How do orders arrive/)
    await press('By phone')
    await type('')
    await press('I still don’t know')
    await press('Yes, leave it open')
    expect(q(1).answer).toBe('Left open')
  })

  it('says when words couldn’t be saved on the way to another question, until they are', async () => {
    await oneAside()
    await type('Bob does')
    refused = ['client.keep']
    await press('Set aside (1)')
    expect(box.textContent).toContain('What you typed isn’t saved yet')
    refused = []
    await press('Back to my question')
    expect(field().value).toBe('Bob does')
    expect(box.textContent).not.toContain('isn’t saved yet')
  })

  it('says so when what they sent couldn’t be read', async () => {
    await oneAside()
    Object.assign(q(1), { returned: true, files: [{ id: 'f', name: 'locked.pdf' }] })
    await refetch()
    await press('Set aside (1)')
    expect(box.textContent).toContain('We couldn’t read what you sent.')
    await press(/How do orders arrive/)
    expect(box.textContent).toContain('or take the file off')
    expect(box.textContent).toContain('locked.pdf')
  })

  it('keeps everything typed on “Save and exit”, and stays when that fails', async () => {
    await oneAside()
    await type('Bob does')
    await press('Set aside (1)')
    await press(/How do orders arrive/)
    await type('About fifty')
    refused = ['client.pause']
    await press('Save and exit')
    expect(box.textContent).toContain('That didn’t work.')
    expect(field().value).toBe('About fifty')
    refused = []
    await press('Save and exit')
    expect(heading()).toBe('Your answers are saved')
    expect([q(1).draft, q(2).draft]).toEqual(['About fifty', 'Bob does'])
    await press('Continue')
    expect(heading()).toBe('Who answers the phone?')
    expect(field().value).toBe('Bob does')
    expect(box.textContent).not.toContain('This wasn’t sent.')
  })

  it('shows what was typed last after leaving, though that was in another tab', async () => {
    await visit()
    await type('About forty')
    await press('Save and exit')
    q(1).draft = 'About fifty'
    await press('Continue')
    expect(field().value).toBe('About fifty')
  })

  it('shows words for a question answered in another tab, until they let go of them', async () => {
    await visit()
    await type('About forty')
    Object.assign(q(1), { is: 'settled', answer: 'By email' })
    await press('Next question')
    expect(heading()).toBe('Who answers the phone?')
    expect(box.textContent).toContain('This wasn’t sent.')
    expect(box.textContent).toContain('About forty')
    await press('OK, hide this')
    expect(box.textContent).not.toContain('About forty')
  })

  it('says once that the page was out of date, and sends the words that are still there on the second press', async () => {
    await visit()
    await type('About forty')
    Object.assign(q(1), { draft: 'About fifty', files: [{ id: 'f', name: 'slip.csv' }] })
    await press('Next question')
    expect(box.querySelectorAll('[role=alert]')).toHaveLength(1)
    expect(box.querySelector('[role=alert]')!.textContent).toBe('This page was out of date.')
    expect(field().value).toBe('About forty')
    expect(box.textContent).toContain('slip.csv')
    expect(q(1)).toMatchObject({ is: 'open', draft: 'About fifty' })
    await press('Try again')
    expect(q(1).answer).toBe('About forty')
    expect(heading()).toBe('Who answers the phone?')
    expect(box.querySelector('[role=alert]')).toBeNull()
  })

  it('says so on the question they are at now, when the one they pressed on is gone', async () => {
    await visit()
    Object.assign(q(1), { is: 'settled', answer: 'By email' })
    await press('I’m done with the interview')
    await press('Yes, I’m done')
    expect(stage).toBe('question')
    expect(heading()).toBe('Who answers the phone?')
    expect(box.querySelector('[role=alert]')!.textContent).toBe('This page was out of date.')
  })

  it('isn’t out of date by its own doing, however fast they press', async () => {
    await oneAside()
    await type('Bob does')
    let arrive = () => {}
    const wait = new Promise<void>((resolve) => (arrive = resolve))
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.body) await wait
      return server(url, init)
    })
    // Each of these has something to save, and none of the replies is back yet.
    await press('Set aside (1)')
    await press(/How do orders arrive/)
    await type('About fifty')
    await press('Back to my question')
    await type('Bob and Sue')
    await press('Not sure, come back to this')
    await act(async () => {
      arrive()
      await new Promise((resolve) => setTimeout(resolve, 100))
    })
    expect(heading()).toBe('How many on a Saturday?')
    expect(questions.slice(0, 2)).toMatchObject([
      { is: 'aside', draft: 'About fifty' },
      { is: 'aside', draft: 'Bob and Sue' },
    ])
    expect(box.querySelector('[role=alert]')).toBeNull()
  })

  it('is there again after “Continue”, with what was typed before the page noticed the break', async () => {
    await visit()
    await type('About forty')
    stage = 'paused'
    await refetch()
    await press('Continue')
    expect(q(1).draft).toBe('About forty')
    expect(field().value).toBe('About forty')
  })

  it('doesn’t stand in the way of “Continue” once it is gone, and its words are shown', async () => {
    await visit()
    await type('About forty')
    stage = 'paused'
    await refetch()
    Object.assign(q(1), { is: 'settled', answer: 'By email' })
    await press('Continue')
    expect(heading()).toBe('Who answers the phone?')
    expect(box.textContent).toContain('This wasn’t sent.')
    expect(box.textContent).toContain('About forty')
  })

  it('shows such words before leaving, too, and leaves on the second press', async () => {
    await visit()
    await type('About forty')
    Object.assign(q(1), { is: 'settled', answer: 'By email' })
    await press('Save and exit')
    expect(box.textContent).toContain('This wasn’t sent.')
    expect(box.textContent).toContain('About forty')
    await press('Save and exit')
    expect(heading()).toBe('Your answers are saved')
  })

  it('raises no alarm when it went through but the answer got lost', async () => {
    lost = ['client.answer', 'client.leaveOpen']
    await oneAside()
    expect(box.textContent).not.toContain('This wasn’t sent.')
    await press('Set aside (1)')
    await press(/How do orders arrive/)
    await type('About fifty')
    await press('Send answer')
    expect(q(1).answer).toBe('By phone\n\nAbout fifty')
    expect(heading()).toBe('Who answers the phone?')
    expect(box.textContent).not.toContain('This wasn’t sent.')
    await type('Bob does')
    await press('Not sure, come back to this')
    await press('Set aside (1)')
    await press(/Who answers/)
    await type('Bob and Sue')
    await press('I still don’t know')
    await press('Yes, leave it open')
    expect(q(2).answer).toBe('Left open')
    expect(box.textContent).not.toContain('This wasn’t sent.')
  })

  it('shows words that never arrived, though the question was answered elsewhere meanwhile', async () => {
    await visit()
    await type('About forty')
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    await press('Next question')
    expect(box.textContent).toContain('That didn’t reach us.')
    Object.assign(q(1), { is: 'settled', answer: 'About fifty' })
    vi.stubGlobal('fetch', server)
    await refetch()
    expect(heading()).toBe('Who answers the phone?')
    expect(box.textContent).toContain('This wasn’t sent.')
    expect(box.textContent).toContain('About forty')
  })

  it('goes back to their question when the open one is settled in another tab', async () => {
    await oneAside()
    await press('Set aside (1)')
    await press(/How do orders arrive/)
    Object.assign(q(1), { is: 'settled', answer: 'By email' })
    await refetch()
    expect(heading()).toBe('Who answers the phone?')
  })

  it('can be opened without a connection, and says when an answer didn’t reach us', async () => {
    await oneAside()
    await act(async () => onlineManager.setOnline(false))
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    await press('Set aside (1)')
    await press(/How do orders arrive/)
    expect(field().value).toBe('About forty')
    await press('Send answer')
    expect(box.textContent).toContain('That didn’t reach us.')
    expect(field().value).toBe('About forty')
  })

  it('doesn’t call a trial’s last question the finish while one is waiting', async () => {
    trial = true
    questions = [{ ...asked(7, 'Question 7?'), is: 'aside' }, asked(8, 'Question 8?')]
    await visit()
    expect(box.textContent).toContain('Question 8 of 8')
    expect(button('Finish')).toBeUndefined()
    questions[0]!.is = 'settled'
    await refetch()
    expect(button('Finish')).toBeDefined()
  })
})
