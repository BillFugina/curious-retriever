import { QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { queryClient } from '@/lib/trpc'
import { ChangeList } from '@/pages/client/change-list'

const part = (key: string, lines: { label: string; text: string }[], checked = false) => ({
  key,
  lines,
  revision: 1,
  checked,
})

/** The list as a client first sees it, or after they have said yes, or once it's signed off. */
function page({ checked = false, signedOff = false } = {}) {
  const view = {
    stage: 'written',
    kind: 'changes',
    ownerName: 'Bill',
    version: 1,
    signedOff,
    parts: [
      part(
        'changes',
        [
          { label: 'New', text: 'Add a phone order yourself.' },
          { label: 'Fix', text: 'Show late changes on the list.' },
        ],
        checked,
      ),
      part('keep', [{ label: '', text: 'Ordering online.' }], checked),
      part('privacy', [], checked),
      part('open', [], checked),
    ],
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ChangeList id="00000000-0000-4000-8000-000000000000" view={view as never} hold={() => {}} leave={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the client’s list of changes', () => {
  it('can be put in order, then confirmed with one yes', () => {
    const html = page()
    for (const words of [
      'Drag an item by its dots',
      'Move number 1: Add a phone order yourself.',
      'Move number 2: Show late changes on the list.',
      'Keep as it is',
      'Yes, that’s my list',
      'Something’s wrong or missing',
    ]) {
      expect(html).toContain(words)
    }
    // Empty parts say nothing.
    expect(html).not.toContain('Still open')
    expect(html).not.toContain('Privacy and security')
  })

  it('can still be moved after the yes', () => {
    const html = page({ checked: true })
    expect(html).toContain('You’ve confirmed your list')
    expect(html).toContain('Move number 1')
    expect(html).not.toContain('Yes, that’s my list')
  })

  it('is only read once it’s signed off', () => {
    const html = page({ checked: true, signedOff: true })
    expect(html).toContain('Bill has signed it off')
    expect(html).not.toContain('Move number 1')
    expect(html).not.toContain('Something’s wrong or missing')
  })
})
