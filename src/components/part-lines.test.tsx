import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PartLines } from '@/components/part-lines'

const count = (html: string, words: string) => html.split(words).length - 1

describe('the lines of one part', () => {
  it('says a label once over the lines that share it, and keeps their order', () => {
    const html = renderToStaticMarkup(
      <PartLines
        lines={[
          { label: 'Must have', text: 'First' },
          { label: 'Must have', text: 'Second' },
          { label: 'Should have', text: 'Third' },
          { label: 'Must have', text: 'Fourth' },
        ]}
      />,
    )
    // Said again only where another label came between.
    expect(count(html, 'Must have')).toBe(2)
    expect(count(html, 'Should have')).toBe(1)
    expect(html.replace(/<[^>]+>/g, ' ')).toMatch(/First.*Second.*Third.*Fourth/)
  })

  it('marks each line that changed', () => {
    const html = renderToStaticMarkup(
      <PartLines
        lines={[
          { label: '', text: 'Same' },
          { label: '', text: 'Different', changed: true },
        ]}
      />,
    )
    expect(count(html, 'New or changed')).toBe(1)
  })
})
