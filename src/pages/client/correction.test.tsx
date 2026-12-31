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
import { Review } from '@/pages/client/review'

const id = '00000000-0000-4000-8000-000000000000'
const part = (key: string, text: string, checked = false) => ({
  key,
  lines: [{ label: '', text }],
  revision: 1,
  checked,
  draft: '',
})
const requirements = () => ({
  ownerName: 'Bill',
  kind: 'new',
  stage: 'written',
  version: 1,
  signedOff: false,
  updating: null as { key: string; words: string } | null,
  made: [] as string[],
  parts: [part('problem', 'Orders get lost.'), part('goals', 'Fewer mistakes.')],
})
const changes = () => ({ ...requirements(), kind: 'changes', parts: [part('changes', 'Text me.', true)] })

type Sent = {
  draft: string
  correction: string
  key: string
  seen: string
  sent: string
  revision: number
  lines: { label: string; text: string }[]
}

describe('a correction the client is typing', () => {
  let box: HTMLElement
  let root: Root
  const scrollTo = vi.fn()
  /** The document as the server has it, and what the server says no to. */
  let document_: ReturnType<typeof requirements>
  let refused: string[]
  /** How often the server has been read. */
  let reads: number
  /** Where the interview stands, for the page around the document. */
  let interview: { stage: string; round: number }
  let sent: { step: string; input: Sent }[]
  /** An update the server is still working on. */
  let slow: boolean
  /** Holds back the next answer, or loses it. */
  let onTheWay: (() => Promise<void>) | undefined

  const fixed = (mine: ReturnType<typeof part>) =>
    Object.assign(mine, {
      draft: '',
      checked: false,
      revision: mine.revision + 1,
      lines: [{ label: '', text: 'Now right.' }],
    })

  /** Answers the way the server does, without one. */
  const server = async (url: string, init?: RequestInit) => {
    const steps = new URL(url, 'http://localhost').pathname.split('/').pop()!.split(',')
    const step = steps[0]!
    if (!init?.body) {
      const pages: Record<string, unknown> = {
        me: { email: 'bob@example.com', role: 'client' },
        'client.interview': { ...interview, trial: false, kind: 'new', ownerName: 'Bill', closing: '' },
        'client.document': { ...document_, at: ++reads },
      }
      if (step !== 'client.document' || refused.includes(step)) {
        const answers = steps.map((name) =>
          refused.includes(name)
            ? { error: superjson.serialize({ message: 'No.', code: -32603, data: { code: 'FORBIDDEN' } }) }
            : { result: { data: superjson.serialize(pages[name]) } },
        )
        return new Response(JSON.stringify(answers), { status: 207 })
      }
    } else {
      const input = superjson.deserialize<Sent>(JSON.parse(String(init!.body))[0])
      sent.push({ step, input })
      const mine = document_.parts.find((p) => p.key === input.key) ?? document_.parts[0]!
      const no = (message: string) => {
        const error = superjson.serialize({ message, code: -32603, data: { code: 'BAD_REQUEST' } })
        return new Response(JSON.stringify([{ error }]), { status: 500 })
      }
      if (input.seen !== undefined && ![input.seen, input.draft ?? input.correction].includes(mine.draft)) {
        return no('This has changed since.')
      }
      if (step === 'client.fixPart') mine.draft = input.correction
      if (refused.includes(step)) return no('That didn’t work. Try again.')
      // Already made, there is nothing to keep.
      if (step === 'client.saveCorrection' && !document_.made.includes(input.sent)) mine.draft = input.draft.trim()
      if (step === 'client.checkList') {
        const seen = (input as unknown as { parts: { key: string; revision: number }[] }).parts
        const stale = document_.parts.some((p) => seen.find((s) => s.key === p.key)?.revision !== p.revision)
        if (stale) return no('The list has changed. Have another look.')
        for (const p of document_.parts) p.checked = true
      }
      // Rewritten since it was on their screen, it stays unchecked.
      if (step === 'client.checkPart' && mine.revision === input.revision) mine.checked = true
      // A moved list has to be confirmed again.
      if (step === 'client.orderChanges')
        Object.assign(mine, { lines: input.lines, checked: false, revision: mine.revision + 1 })
      if (step === 'client.fixPart' && slow) document_.updating = { key: mine.key, words: input.correction }
      if (step === 'client.fixPart' && !slow) {
        document_.made = [...document_.made, input.sent]
        fixed(mine)
      }
    }
    const answer = JSON.stringify([{ result: { data: superjson.serialize({ ...document_, at: ++reads }) } }])
    const wait = onTheWay
    onTheWay = undefined
    await wait?.()
    return new Response(answer)
  }

  beforeEach(() => {
    document_ = requirements()
    refused = []
    reads = 0
    interview = { stage: 'finished', round: 1 }
    sent = []
    onTheWay = undefined
    slow = false
    startOver()
    scrollTo.mockClear()
    vi.stubGlobal('scrollTo', scrollTo)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', server)
    box = document.body.appendChild(document.createElement('div'))
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    box.remove()
    queryClient.clear()
    onlineManager.setOnline(true)
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  /** Opens the page as if for the first time, like a reload or another day. */
  const visit = async (page = <Review id={id} closing="" typing={() => {}} />) => {
    if (box.childNodes.length) await act(async () => root.unmount())
    queryClient.clear()
    root = createRoot(box)
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[`/${id}`]}>
            <Routes>
              <Route path="/:id" element={page} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      ),
    )
    await vi.waitFor(() => act(async () => expect(box.textContent).not.toContain('One moment')))
  }
  const button = (name: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === name)
  const press = async (name: string) => {
    const found = button(name)
    if (!found) throw new Error(`No “${name}” in: ${box.textContent}`)
    await act(async () => {
      found.click()
      // The answer has to come within the same act: React can lose an update that falls between two.
      // The first time a heading is given the keyboard here takes about 10 ms by itself.
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
  }
  const shows = (words: string) => vi.waitFor(() => act(async () => expect(box.textContent).toContain(words)))
  /** What coming back to the tab does. */
  const refetch = async (checked: number) => {
    await act(async () => queryClient.invalidateQueries())
    const count = () => box.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')
    await vi.waitFor(() => act(async () => expect(count()).toBe(String(checked))))
  }
  const field = () => box.querySelector('textarea')!
  const type = (words: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), words)
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })

  it('is there again after “Save and exit”, and can be finished', async () => {
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    await press('Save and exit')
    await shows('Your checks are saved')

    await visit()
    expect(box.textContent).toContain('Orders get lost.')
    expect(box.textContent).toContain('Cakes too')
    expect(button('Yes, that’s right')).toBeUndefined()

    await press('Finish my correction')
    expect(field().value).toBe('Cakes too')
    await press('Update this part')
    await shows('Now right.')
    expect(box.textContent).not.toContain('Cakes too')
    expect(button('Yes, that’s right')).toBeDefined()
  })

  it('stays on the page when it can’t be saved', async () => {
    refused = ['client.saveCorrection']
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    await press('Save and exit')
    await shows('That didn’t work')
    expect(field().value).toBe('Cakes too')
  })

  it('is kept by “Finish this later” and gone only once deleted', async () => {
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    await press('Finish this later')
    await shows('Finish my correction')
    expect(document.activeElement).toBe(button('Finish my correction'))
    expect(box.textContent).toContain('Your correction is kept for later.')
    await press('Delete it')
    await shows('Yes, that’s right')
    expect(document.activeElement).toBe(button('Something’s wrong or missing'))
    expect(box.textContent).toContain('Your correction is deleted.')
    expect(sent.map((s) => s.input.draft)).toEqual(['Cakes too', ''])
    await press('Something’s wrong or missing')
    expect(field().value).toBe('')
    // Nothing typed, so there is nothing to save.
    await press('Cancel')
    expect(sent).toHaveLength(2)
  })

  it('is still in the form after an update fails, and after a reload', async () => {
    refused = ['client.fixPart']
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    await press('Update this part')
    await shows('That didn’t work')
    expect(field().value).toBe('Cakes too')
    await visit()
    expect(box.textContent).toContain('Cakes too')
  })

  it('is left as it was by an emptied form', async () => {
    document_.parts[0]!.draft = 'Cakes too'
    await visit()
    await press('Finish my correction')
    await type('')
    await press('Cancel')
    await shows('Finish my correction')
    expect(box.textContent).toContain('Cakes too')
    expect(sent).toHaveLength(0)
  })

  it('is shown as under way after a reload in the middle of an update, until it’s made', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    // Every part was confirmed, and it isn't the first one, or the only one with something kept.
    document_.parts.forEach((p) => (p.checked = true))
    document_.parts[0]!.draft = 'Not this one'
    document_.parts[1]!.draft = 'Cakes too'
    document_.updating = { key: 'goals', words: 'Cakes too' }
    await visit()
    expect(box.textContent).toContain('Updating “Goals, and what is left out”…')
    expect(box.textContent).toContain('Cakes too')

    // It changed an earlier part too, but they come back to the one they were correcting.
    fixed(document_.parts[0]!)
    fixed(document_.parts[1]!)
    document_.updating = null
    await act(() => vi.advanceTimersByTimeAsync(5000))
    await shows('Now right.')
    expect(box.querySelector('h1')!.textContent).toBe('Goals, and what is left out')
    expect(box.textContent).not.toContain('Updating “')
  })

  it('stays in the form when its part is confirmed in another tab', async () => {
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    document_.parts[0]!.checked = true
    await refetch(1)
    expect(field().value).toBe('Cakes too')
    expect(box.textContent).toContain('Orders get lost.')
  })

  it('shows what another tab kept before it is replaced', async () => {
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    document_.parts[0]!.draft = 'Pies too'
    await press('Finish this later')
    await shows('This has changed since.')
    await shows('Pies too')
    expect(field().value).toBe('Cakes too')
    expect(document_.parts[0]!.draft).toBe('Pies too')
    await press('Finish this later')
    await shows('Finish my correction')
    expect(document_.parts[0]!.draft).toBe('Cakes too')
  })

  it('isn’t offered again when it was made but the answer got lost', async () => {
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    onTheWay = () => Promise.reject(new TypeError('Failed to fetch'))
    await press('Update this part')
    await shows('Now right.')
    expect(field()).toBeNull()
    expect(box.textContent).not.toContain('Failed to fetch')
    expect(button('Yes, that’s right')).toBeDefined()
  })

  const atTop = () => {
    expect(scrollTo).toHaveBeenCalledWith(0, 0)
    expect(document.activeElement).toBe(box.querySelector('h1'))
  }

  it('starts at the top when a lost answer turns out to have been made, after the form came back', async () => {
    let arrive = () => {}
    const read = new Promise<void>((resolve) => (arrive = resolve))
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    onTheWay = () => Promise.reject(new TypeError('Failed to fetch'))
    // The page can't be read again until the form is back.
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!init?.body) await read
      return server(url, init)
    })
    await press('Update this part')
    expect(field().value).toBe('Cakes too')
    scrollTo.mockClear()
    await act(async () => arrive())
    await shows('Now right.')
    expect(field()).toBeNull()
    atTop()
  })

  it('starts at the top when their yes met a part that had been rewritten', async () => {
    await visit()
    fixed(document_.parts[0]!)
    scrollTo.mockClear()
    await press('Yes, that’s right')
    await shows('Now right.')
    atTop()
  })

  it('reads a rewritten part from its heading, though they had put a correction away on it', async () => {
    await visit()
    await press('Something’s wrong or missing')
    await press('Cancel')
    fixed(document_.parts[0]!)
    scrollTo.mockClear()
    await press('Yes, that’s right')
    await shows('Now right.')
    atTop()
    // Closing the form still hands the keyboard back.
    await press('Something’s wrong or missing')
    await press('Cancel')
    expect(document.activeElement).toBe(button('Something’s wrong or missing'))
  })

  it('starts a list at the top when it was confirmed though the answer got lost', async () => {
    document_ = changes()
    document_.parts[0]!.checked = false
    await visit()
    scrollTo.mockClear()
    onTheWay = () => Promise.reject(new TypeError('Failed to fetch'))
    await press('Yes, that’s my list')
    await shows('You’ve confirmed your list')
    atTop()
  })

  it('doesn’t call a correction kept when it turns out to have been made', async () => {
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    onTheWay = () => Promise.reject(new TypeError('Failed to fetch'))
    // The page can't be read again, so the form stays until they put it away.
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!init?.body) await new Promise(() => {})
      return server(url, init)
    })
    await press('Update this part')
    scrollTo.mockClear()
    await press('Finish this later')
    await shows('Now right.')
    expect(box.textContent).not.toContain('kept for later')
    expect(button('Delete it')).toBeUndefined()
    atTop()
  })

  it('starts a changed list at the top when their yes to the old one is refused', async () => {
    document_ = changes()
    document_.parts[0]!.checked = false
    await visit()
    fixed(document_.parts[0]!)
    scrollTo.mockClear()
    await press('Yes, that’s my list')
    await shows('Now right.')
    atTop()
  })

  it('starts a rewritten part at the top though the answer to their yes got lost', async () => {
    await visit()
    fixed(document_.parts[0]!)
    scrollTo.mockClear()
    onTheWay = () => Promise.reject(new TypeError('Failed to fetch'))
    await press('Yes, that’s right')
    await shows('Now right.')
    atTop()
  })

  it('starts a new version of the document at its top', async () => {
    await visit()
    scrollTo.mockClear()
    document_ = { ...requirements(), version: 2, parts: [part('problem', 'A new round.')] }
    await act(async () => queryClient.invalidateQueries())
    await shows('A new round.')
    atTop()
  })

  /** What coming back to the tab does, whatever it finds. */
  const heard = async () => {
    scrollTo.mockClear()
    await act(async () => queryClient.invalidateQueries())
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)))
  }
  const moveDown = async () => {
    await act(async () => box.querySelector<HTMLElement>('[aria-label^="Move number 1"]')!.click())
    await press('Move down')
  }
  const list = () => {
    document_ = changes()
    document_.parts[0]!.lines.push({ label: '', text: 'Call me.' })
  }

  it('starts a part at its top when it is rewritten elsewhere while they read it', async () => {
    await visit()
    fixed(document_.parts[0]!)
    await heard()
    await shows('Now right.')
    atTop()
  })

  it('leaves a part where it is when a refresh brings nothing new to it', async () => {
    await visit()
    fixed(document_.parts[1]!)
    await heard()
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('waits until the form is put away to show a rewrite that arrived while they typed', async () => {
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    document_.parts[0]!.revision++
    document_.parts[0]!.lines = [{ label: '', text: 'Now right.' }]
    await heard()
    await shows('has changed since you started typing')
    expect(scrollTo).not.toHaveBeenCalled()
    await press('Finish this later')
    await shows('Finish my correction')
    atTop()
  })

  it('leaves a list where it is when they move an item, which unconfirms it', async () => {
    list()
    await visit()
    expect(box.textContent).toContain('You’ve confirmed your list')
    scrollTo.mockClear()
    await moveDown()
    await shows('Yes, that’s my list')
    expect(document_.parts[0]!.lines[0]!.text).toBe('Call me.')
    expect(scrollTo).not.toHaveBeenCalled()
    // Nor does the next refresh find anything new.
    await heard()
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('starts a list at its top when another window puts it in a new order', async () => {
    list()
    await visit()
    document_.parts[0]!.lines.reverse()
    await heard()
    atTop()
  })

  it('leaves a list where it is when a move is saved but the answer gets lost', async () => {
    list()
    await visit()
    scrollTo.mockClear()
    onTheWay = () => Promise.reject(new TypeError('Failed to fetch'))
    await moveDown()
    await shows('Failed to fetch')
    await shows('Yes, that’s my list')
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('starts a list at its top when another window undoes a move of theirs', async () => {
    list()
    await visit()
    await moveDown()
    document_.parts[0]!.lines.reverse()
    await heard()
    atTop()
  })

  it('starts a list at its top when another window confirms it', async () => {
    list()
    document_.parts[0]!.checked = false
    await visit()
    box.querySelector<HTMLElement>('[aria-label^="Move number 1"]')!.focus()
    document_.parts[0]!.checked = true
    await heard()
    await shows('You’ve confirmed your list')
    atTop()
  })

  it('leaves a list where it is when a move can’t be saved', async () => {
    list()
    refused = ['client.orderChanges']
    // The mock changes the list only if it gets that far.
    await visit()
    scrollTo.mockClear()
    await moveDown()
    await shows('That didn’t work')
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('drops “kept for later” once a correction put away half way turns out to be made', async () => {
    slow = true
    let arrive = () => {}
    const read = new Promise<void>((resolve) => (arrive = resolve))
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    onTheWay = () => Promise.reject(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!init?.body) await read
      return server(url, init)
    })
    await press('Update this part')
    await press('Finish this later')
    await shows('What you said')
    document_.made = [sent[0]!.input.sent]
    document_.updating = null
    fixed(document_.parts[0]!)
    scrollTo.mockClear()
    await act(async () => arrive())
    await act(async () => queryClient.invalidateQueries())
    await shows('Now right.')
    expect(box.textContent).not.toContain('kept for later')
    atTop()
  })

  it('keeps what was typed after a failed update, though another tab finished that one', async () => {
    refused = ['client.fixPart']
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    await press('Update this part')
    await shows('That didn’t work')
    await type('Cakes and pies')
    document_.made = [sent.at(-1)!.input.sent]
    document_.parts[1]!.checked = true
    fixed(document_.parts[0]!)
    await refetch(1)
    expect(field().value).toBe('Cakes and pies')
  })

  it('stays with them when a list is signed off as they type', async () => {
    document_ = changes()
    await visit()
    await press('Something’s wrong or missing')
    await type('Call me')
    document_.signedOff = true
    await act(async () => queryClient.invalidateQueries())
    await shows('Bill has signed it off')
    expect(field().value).toBe('Call me')
    await press('Close without saving')
    expect(box.querySelector('textarea')).toBeNull()
    expect(document.activeElement?.tagName).toBe('OL')
  })

  it('can be put away once its part is signed off, though it can’t be saved', async () => {
    document_.parts.forEach((p) => (p.checked = true))
    await visit()
    await press('The problem✓ Checked')
    await press('Something’s wrong or missing')
    await type('Cakes too')
    document_.signedOff = true
    refused = ['client.saveCorrection']
    await press('Finish this later')
    await shows('Bill has signed this off, so your correction can’t be added')
    expect(field().value).toBe('Cakes too')
    expect(box.textContent).not.toContain('That didn’t work')
    expect(button('Finish this later')).toBeUndefined()
    expect(button('Update this part')).toBeUndefined()
    await press('Close without saving')
    expect(document.activeElement?.textContent).toBe('Back to all parts')
    await press('Back to all parts')
    await shows('Bill has signed it off')
  })

  it('can be closed when it can’t be saved, and what was kept before stays', async () => {
    document_.parts[0]!.draft = 'Cakes'
    refused = ['client.saveCorrection']
    await visit()
    await press('Finish my correction')
    expect(button('Close without saving')).toBeUndefined()
    await type('Cakes and pies')
    await press('Finish this later')
    await shows('That didn’t work')
    await press('Close without saving')
    await shows('Your correction, not made yet')
    expect(box.textContent).toContain('Cakes')
    expect(box.textContent).not.toContain('pies')
    expect(box.textContent).not.toContain('That didn’t work')
  })

  it('stays with them when it can’t be saved and the interview was opened again', async () => {
    refused = ['client.saveCorrection']
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    document_.stage = 'none'
    await press('Finish this later')
    await shows('That didn’t work')
    expect(field().value).toBe('Cakes too')
    // Once they let go of it, the page moves on.
    await press('Close without saving')
    await shows('That’s everything')
  })

  it('stays with them whatever the page around it hears', async () => {
    await visit(<Interview />)
    await press('Something’s wrong or missing')
    await type('Cakes too')
    interview = { stage: 'unavailable', round: 2 }
    document_.stage = 'none'
    refused = ['me']
    await act(async () => queryClient.invalidateQueries())
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(field().value).toBe('Cakes too')
    await press('Finish this later')
    await shows('This is your space')
    expect(document_.parts[0]!.draft).toBe('Cakes too')
  })

  it('stays with them while another tab’s is being made', async () => {
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    document_.updating = { key: 'goals', words: 'Fewer calls' }
    document_.parts[1]!.checked = true
    await refetch(1)
    expect(field().value).toBe('Cakes too')
    // It was made, then the interview was opened again, before this page looked.
    document_.updating = null
    document_.stage = 'none'
    await act(async () => queryClient.invalidateQueries())
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(field().value).toBe('Cakes too')
  })

  it('is shown as under way when its answer got lost but it is still being made', async () => {
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    refused = ['client.fixPart']
    document_.updating = { key: 'problem', words: 'Cakes too' }
    await press('Update this part')
    await shows('Updating “The problem”…')
    document_.made = [sent.at(-1)!.input.sent]
    document_.updating = null
    fixed(document_.parts[0]!)
    await act(async () => queryClient.invalidateQueries())
    await shows('Now right.')
    expect(field()).toBeNull()
  })

  it('says so when the part was rewritten while they typed', async () => {
    await visit()
    await press('Something’s wrong or missing')
    await type('Remove the second item')
    expect(box.textContent).not.toContain('has changed since you started typing')
    document_.version = 2
    document_.parts[0]!.lines = [{ label: '', text: 'Something else.' }]
    await act(async () => queryClient.invalidateQueries())
    await shows('Something else.')
    expect(box.textContent).toContain('has changed since you started typing')
    expect(field().value).toBe('Remove the second item')
  })

  it.each(['Finish this later', 'Update this part'])('stays in the form when “%s” has no connection', async (name) => {
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    onlineManager.setOnline(false)
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    await press(name)
    await shows('Check your connection')
    expect(field().value).toBe('Cakes too')
    expect(field().readOnly).toBe(false)
  })

  it('can be typed on after it failed to send, though the page can’t be read again yet', async () => {
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    vi.stubGlobal('fetch', (_: string, init?: RequestInit) =>
      init?.body ? Promise.reject(new TypeError('Failed to fetch')) : new Promise(() => {}),
    )
    await press('Finish this later')
    await shows('Check your connection')
    expect(field().readOnly).toBe(false)
    await press('Update this part')
    await shows('Try again')
    expect(field().value).toBe('Cakes too')
  })

  it('leaves no error behind when it is emptied after it couldn’t be saved', async () => {
    refused = ['client.saveCorrection']
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    await press('Finish this later')
    await shows('That didn’t work')
    await type('')
    await press('Cancel')
    expect(button('Yes, that’s right')).toBeDefined()
    expect(box.textContent).not.toContain('That didn’t work')
  })

  it('stays with them when they typed on and another tab is making what they sent before', async () => {
    refused = ['client.fixPart']
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes')
    await press('Update this part')
    await shows('That didn’t work')
    await type('Cakes and pies')
    document_.updating = { key: 'problem', words: 'Cakes' }
    document_.parts[1]!.checked = true
    await refetch(1)
    expect(field().value).toBe('Cakes and pies')
  })

  it('says so when another tab moved the lines, but not when they did', async () => {
    document_ = changes()
    document_.parts[0]!.lines.push({ label: '', text: 'Call me.' })
    await visit()
    await press('Something’s wrong or missing')
    await type('Remove number two')
    await act(async () => box.querySelector<HTMLElement>('[aria-label^="Move number 1"]')!.click())
    await press('Move down')
    await vi.waitFor(() => expect(document_.parts[0]!.lines[0]!.text).toBe('Call me.'))
    await act(async () => queryClient.invalidateQueries())
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(box.textContent).not.toContain('has changed since you started typing')
    document_.parts[0]!.lines = [...document_.parts[0]!.lines].reverse()
    await act(async () => queryClient.invalidateQueries())
    await shows('has changed since you started typing')
  })

  it('is sent with the version of the part it is about', async () => {
    document_.parts[0]!.revision = 3
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    await press('Update this part')
    await shows('Now right.')
    expect(sent.at(-1)!.input.revision).toBe(3)
  })

  it('is checked with the server even when nothing in it was changed', async () => {
    document_.parts[0]!.draft = 'Cakes too'
    await visit()
    await press('Finish my correction')
    document_.parts[0]!.draft = ''
    await press('Save and exit')
    await shows('This has changed since.')
    expect(field().value).toBe('Cakes too')
  })

  it('says it was sent when it is put away after a failed update', async () => {
    refused = ['client.fixPart']
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    await press('Update this part')
    await shows('That didn’t work')
    await press('Finish this later')
    await shows('Finish my correction')
    expect(sent.map((s) => s.step)).toEqual(['client.fixPart', 'client.saveCorrection'])
    expect(sent[1]!.input.sent).toBe(sent[0]!.input.sent)
  })

  it('is shown from the answer when the page can’t be read again', async () => {
    await visit()
    const old = { ...structuredClone(document_), at: 0 }
    await press('Something’s wrong or missing')
    await type('Cakes too')
    let arrive = () => {}
    onTheWay = () => new Promise((resolve) => (arrive = resolve))
    await press('Finish this later')
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5)))
    await act(async () => void queryClient.setQueriesData({ queryKey: [['client', 'document']] }, old))
    refused = ['client.document']
    await act(async () => arrive())
    await shows('Finish my correction')
    expect(button('Yes, that’s right')).toBeUndefined()
  })

  it('isn’t undone by the late answer to something done before it', async () => {
    await visit()
    let arrive = () => {}
    onTheWay = () => new Promise((resolve) => (arrive = resolve))
    await press('Yes, that’s right')
    // Another tab keeps one, and this page has read it by the time the answer comes.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5)))
    document_ = { ...requirements(), parts: requirements().parts.map((p) => ({ ...p, draft: 'Cakes too' })) }
    await act(async () => queryClient.invalidateQueries())
    await shows('Finish my correction')
    // Nor can it be read again.
    refused = ['client.document']
    await act(async () => arrive())
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(box.textContent).toContain('Cakes too')
  })

  it('says why it can’t be saved, not what went wrong before', async () => {
    document_ = changes()
    document_.parts[0]!.lines.push({ label: '', text: 'Call me.' })
    refused = ['client.orderChanges']
    await visit()
    await act(async () => box.querySelector<HTMLElement>('[aria-label^="Move number 1"]')!.click())
    await press('Move down')
    await shows('That didn’t work')
    await press('Something’s wrong or missing')
    expect(box.textContent).not.toContain('That didn’t work')
    await type('Text me')
    document_.parts[0]!.draft = 'From another tab'
    await press('Finish this later')
    await shows('This has changed since.')
  })

  it('isn’t undone by an older answer that arrives late', async () => {
    await visit()
    await press('Something’s wrong or missing')
    await type('Cakes too')
    let arrive = () => {}
    onTheWay = () => new Promise((resolve) => (arrive = resolve))
    await act(async () => void queryClient.invalidateQueries())
    await press('Finish this later')
    await shows('Finish my correction')
    await act(async () => arrive())
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(box.textContent).toContain('Cakes too')
    expect(button('Finish my correction')).toBeDefined()
  })

  it('isn’t missed when an older answer arrives before it', async () => {
    await visit()
    const arrive: (() => void)[] = []
    const later = () => new Promise<void>((resolve) => arrive.push(resolve))
    onTheWay = later
    await press('Yes, that’s right')
    // Another tab keeps one, and this page is already reading it when the first answer comes.
    document_ = { ...requirements(), parts: requirements().parts.map((p) => ({ ...p, draft: 'Cakes too' })) }
    onTheWay = later
    await act(async () => void queryClient.invalidateQueries())
    await vi.waitFor(() => expect(arrive).toHaveLength(2))
    for (const answer of arrive) {
      await act(async () => {
        answer()
        await new Promise((resolve) => setTimeout(resolve, 10))
      })
    }
    await shows('Cakes too')
  })

  it('is pointed out in the list of parts', async () => {
    document_.parts.forEach((p) => (p.checked = true))
    document_.parts[1]!.draft = 'Cakes too'
    await visit()
    expect(box.textContent).toContain('Unfinished correction')
    expect(box.textContent).toContain('You have a correction to finish')
    await press('Goals, and what is left outUnfinished correction')
    expect(box.querySelector('[role=progressbar]')!.getAttribute('aria-valuenow')).toBe('1')
  })

  it('is kept for a list of changes that was already confirmed', async () => {
    document_ = changes()
    await visit()
    await press('Something’s wrong or missing')
    await type('Call me')
    await press('Save and exit')
    await shows('Your checks are saved')
    await visit()
    expect(box.textContent).toContain('Call me')
    await press('Finish my correction')
    expect(field().value).toBe('Call me')
  })
})
