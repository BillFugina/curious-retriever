// @vitest-environment jsdom
import { TRPCClientError } from '@trpc/client'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LoadProblem } from '@/components/load-problem'
import { Screen } from '@/components/screen'
import { startOver } from '@/lib/start-at-top'

describe('moving on to another screen', () => {
  let box: HTMLElement
  let root: Root
  const scrollTo = vi.fn()

  beforeEach(() => {
    startOver()
    window.history.replaceState(null, '', '/')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('scrollTo', scrollTo)
    box = document.body.appendChild(document.createElement('div'))
    root = createRoot(box)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    box.remove()
    scrollTo.mockClear()
    vi.unstubAllGlobals()
  })

  /** A screen with a box to type in, or one still loading. */
  const show = (place: string, { loading = false, typing = false } = {}) =>
    act(async () =>
      root.render(
        <Screen place={loading ? null : place} title={place}>
          {loading ? undefined : typing ? <textarea key={place} autoFocus /> : <p>words</p>}
        </Screen>,
      ),
    )
  const heading = () => box.querySelector('h1')
  /** What the browser does on a move through its history: the address, then word of it. */
  const goBack = (to = '/earlier') => {
    window.history.pushState(null, '', to)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

  it('leaves a page just opened as the browser has it, once it has something to show', async () => {
    await show('loading', { loading: true })
    expect(scrollTo).not.toHaveBeenCalled()
    await show('first')
    expect(scrollTo).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(document.body)
  })

  it('starts the next one at its top, with its heading under the keyboard', async () => {
    await show('first')
    scrollTo.mockClear()
    await show('second')
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
    expect(document.activeElement).toBe(heading())
  })

  it('stays put when the same one is drawn again', async () => {
    await show('first')
    await show('second')
    scrollTo.mockClear()
    await show('second')
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('leaves their place alone on the way back', async () => {
    await show('first')
    await show('second')
    scrollTo.mockClear()
    goBack()
    await show('first')
    expect(scrollTo).not.toHaveBeenCalled()

    // What comes after that starts at its top, pressed for or not.
    await show('second')
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
  })

  it('forgets they went back once they press something', async () => {
    await show('first')
    scrollTo.mockClear()
    goBack()
    box.click()
    await show('second')
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
  })

  it('counts a load problem as a screen of its own, so the page after it starts at its top', async () => {
    await act(async () => root.render(<LoadProblem error={new Error()} retry={() => {}} />))
    await act(async () => root.render(<Screen place={null} title="One moment…" />))
    await act(async () => root.render(<Screen place="the page" title="the page" hint="words" />))
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
    expect(document.activeElement).toBe(heading())
  })

  it('counts a screen that is only a title, when it says which one it is', async () => {
    await show('first')
    scrollTo.mockClear()
    await act(async () => root.render(<Screen place="refused" title="Only the owner can" />))
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
    expect(document.activeElement).toBe(heading())
  })

  it('tells one kind of load problem from another', async () => {
    const refused = (code: string) => Object.assign(new TRPCClientError('no'), { data: { code } })
    const fail = (error: unknown) =>
      act(async () =>
        root.render(
          <MemoryRouter>
            <LoadProblem error={error} retry={() => {}} />
          </MemoryRouter>,
        ),
      )
    await fail(new Error())
    for (const code of ['UNAUTHORIZED', 'NOT_FOUND']) {
      scrollTo.mockClear()
      await fail(refused(code))
      expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
    }
  })

  it('stays put when a load problem shown inside a page is drawn again', async () => {
    const page = () =>
      act(async () =>
        root.render(
          <Screen place="tab" title="the project" hint="words">
            <LoadProblem error={new Error()} retry={() => {}} />
          </Screen>,
        ),
      )
    await page()
    await page()
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('doesn’t take a link to a spot on the page for going back', async () => {
    await show('first')
    scrollTo.mockClear()
    goBack('#further-down')
    await show('second')
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
  })

  it('uses up going back on the screen it brings, though that looks like the last one', async () => {
    await show('first')
    scrollTo.mockClear()
    goBack('?topic=2')
    await show('first')
    await show('second')
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
  })

  it('leaves the keyboard on a button the new screen put it on', async () => {
    await show('first')
    scrollTo.mockClear()
    await act(async () =>
      root.render(
        <Screen place="second" title="second">
          <button autoFocus>Back to my question</button>
        </Screen>,
      ),
    )
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
    expect(document.activeElement?.tagName).toBe('BUTTON')
  })

  it('leaves them in a box they are typing in', async () => {
    await show('first')
    scrollTo.mockClear()
    await show('second', { typing: true })
    expect(scrollTo).not.toHaveBeenCalled()
    expect(document.activeElement?.tagName).toBe('TEXTAREA')
  })
})
