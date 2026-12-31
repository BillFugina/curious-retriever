// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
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
        <Screen place={place} title={place}>
          {loading ? undefined : typing ? <textarea key={place} autoFocus /> : <p>words</p>}
        </Screen>,
      ),
    )
  const heading = () => box.querySelector('h1')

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

  it('leaves their place alone on the way back, until they press something', async () => {
    await show('first')
    await show('second')
    scrollTo.mockClear()
    window.dispatchEvent(new PopStateEvent('popstate'))
    await show('first')
    expect(scrollTo).not.toHaveBeenCalled()

    box.click()
    await show('second')
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
  })

  it('counts a load problem as a screen of its own, so the page after it starts at its top', async () => {
    await act(async () => root.render(<LoadProblem error={new Error()} retry={() => {}} />))
    await act(async () => root.render(<Screen title="One moment…" />))
    await act(async () => root.render(<Screen title="the page" hint="words" />))
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0)
    expect(document.activeElement).toBe(heading())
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

  it('leaves them in a box they are typing in', async () => {
    await show('first')
    scrollTo.mockClear()
    await show('second', { typing: true })
    expect(scrollTo).not.toHaveBeenCalled()
    expect(document.activeElement?.tagName).toBe('TEXTAREA')
  })
})
