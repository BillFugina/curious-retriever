// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetAll, recall, remember } from '@/lib/unsent'

describe('words not sent yet', () => {
  beforeEach(() => window.sessionStorage.clear())
  afterEach(() => vi.unstubAllGlobals())

  it('are kept until they are let go of', () => {
    remember('one', { text: 'half a thought' })
    remember('two', { text: '' })
    expect(recall('one')).toEqual({ text: 'half a thought' })
    remember('one', undefined)
    expect(recall('one')).toBeUndefined()
    expect(recall('two')).toEqual({ text: '' })
  })

  it('go on signing out, and nothing else of the tab’s does', () => {
    window.sessionStorage.setItem('other', 'stays')
    remember('one', 'half a thought')
    remember('two', 'another')
    forgetAll()
    expect(Object.keys(window.sessionStorage)).toEqual(['other'])
  })

  it('are only on the page where the browser refuses to keep them', () => {
    const refuse = () => {
      throw new DOMException('no', 'SecurityError')
    }
    vi.stubGlobal('sessionStorage', { getItem: refuse, setItem: refuse, removeItem: refuse })
    expect(() => remember('one', 'half a thought')).not.toThrow()
    expect(recall('one')).toBeUndefined()
    expect(() => forgetAll()).not.toThrow()
  })
})
