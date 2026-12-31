// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorBoundary } from '@/components/error-boundary'

describe('a page that fails to draw', () => {
  let box: HTMLElement
  let root: Root
  let broken = true

  function Page() {
    if (broken) throw new Error('Rosa’s private answer')
    return <p>The page</p>
  }

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    // React reports what a boundary catches. That's expected here.
    vi.spyOn(console, 'error').mockImplementation(() => {})
    broken = true
    box = document.body.appendChild(document.createElement('div'))
    root = createRoot(box)
    await act(async () =>
      root.render(
        <ErrorBoundary>
          <Page />
        </ErrorBoundary>,
      ),
    )
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    box.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('says something went wrong, and offers a way back', () => {
    expect(box.textContent).toContain('Something went wrong')
    expect([...box.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Try again',
      'Go to your start page',
    ])
  })

  it('shows nothing about what failed', () => {
    expect(box.innerHTML).not.toContain('private')
    expect(box.innerHTML).not.toContain('Rosa')
  })

  it('draws the page again when they go back', async () => {
    broken = false
    await act(async () => window.dispatchEvent(new PopStateEvent('popstate')))
    expect(box.textContent).toBe('The page')
  })
})
