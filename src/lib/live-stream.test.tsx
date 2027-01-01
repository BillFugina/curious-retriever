import { describe, expect, it } from 'vitest'
import { backoffMs, streamErrorAction } from './live-stream'

describe('a failed stream', () => {
  it('gets a new token, stops or tries again by what Ably said', () => {
    const said = (code: number) => streamErrorAction(JSON.stringify({ code }))
    expect(said(40142)).toBe('renew')
    expect(said(40101)).toBe('stop')
    expect(said(40160)).toBe('stop')
    expect(said(40112)).toBe('retry')
    expect(streamErrorAction(undefined)).toBe('retry')
    expect(streamErrorAction('not json')).toBe('retry')
  })

  it('waits longer each time, and never much over a minute', () => {
    const waits = [1, 2, 3, 10].map((n) => backoffMs(n, () => 0.5))
    expect(waits).toEqual([2000, 4000, 8000, 60_000])
  })
})
