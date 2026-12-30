// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import superjson from 'superjson'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { queryClient } from '@/lib/trpc'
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
  updating: false,
  parts: [part('problem', 'Orders get lost.'), part('goals', 'Fewer mistakes.')],
})
const changes = () => ({ ...requirements(), kind: 'changes', parts: [part('changes', 'Text me.', true)] })

type Sent = { draft: string; correction: string; key: string }

describe('a correction the client is typing', () => {
  let box: HTMLElement
  let root: Root
  /** The document as the server has it, and what the server says no to. */
  let document_: ReturnType<typeof requirements>
  let refused: string[]
  let sent: { step: string; input: Sent }[]

  /** Answers the way the server does, without one. */
  const server = async (url: string, init?: RequestInit) => {
    const step = new URL(url, 'http://localhost').pathname.split('/').pop()!
    if (step !== 'client.document') {
      const { input } = { input: superjson.deserialize<Sent>(JSON.parse(String(init!.body))[0]) }
      sent.push({ step, input })
      const mine = document_.parts.find((p) => p.key === input.key)!
      if (step === 'client.fixPart') mine.draft = input.correction
      if (refused.includes(step)) {
        const error = superjson.serialize({ message: 'That didn’t work. Try again.', code: -32603, data: {} })
        return new Response(JSON.stringify([{ error }]), { status: 500 })
      }
      if (step === 'client.saveCorrection') mine.draft = input.draft.trim()
      if (step === 'client.fixPart') {
        Object.assign(mine, { draft: '', revision: mine.revision + 1, lines: [{ label: '', text: 'Now right.' }] })
      }
    }
    return new Response(JSON.stringify([{ result: { data: superjson.serialize(document_) } }]))
  }

  beforeEach(() => {
    document_ = requirements()
    refused = []
    sent = []
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', server)
    box = document.body.appendChild(document.createElement('div'))
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    box.remove()
    queryClient.clear()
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
          <MemoryRouter>
            <Review id={id} closing="" />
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
    await act(async () => found.click())
  }
  const shows = (words: string) => vi.waitFor(() => act(async () => expect(box.textContent).toContain(words)))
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
    await press('Delete it')
    await shows('Yes, that’s right')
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

  it('is shown as under way after a reload in the middle of an update', async () => {
    document_.updating = true
    document_.parts[0]!.draft = 'Cakes too'
    await visit()
    expect(box.textContent).toContain('Updating it…')
    expect(box.textContent).toContain('Cakes too')
    expect(button('Finish my correction')).toBeUndefined()
  })

  it('is pointed out in the list of parts', async () => {
    document_.parts.forEach((p) => (p.checked = true))
    document_.parts[1]!.draft = 'Cakes too'
    await visit()
    expect(box.textContent).toContain('Unfinished correction')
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
