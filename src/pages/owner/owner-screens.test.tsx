import { QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Remove } from '@/components/remove'
import { queryClient, trpc } from '@/lib/trpc'
import { Agent } from '@/pages/owner/agent'
import { Ask } from '@/pages/owner/ask'
import { DeleteWarning } from '@/pages/owner/delete-project'
import { Project } from '@/pages/owner/project'

const id = '00000000-0000-4000-8000-000000000000'

/** Draws a page from data already in the cache, the way it would look once loaded. */
function page(path: string, wide = false) {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: wide }) })
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/projects/:id" element={<Project />} />
          <Route path="/projects/:id/ask" element={<Ask />} />
          <Route path="/agent" element={<Agent />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const project = {
  project: { id, name: 'Bakery pre-orders', clientName: 'Rosa', clientEmail: 'rosa@example.com', about: '' },
  notes: [],
  topics: [],
  ownerName: 'Bill',
}
const interview = {
  stage: 'open',
  answered: 3,
  sessions: 2,
  lastAnsweredAt: new Date(),
  done: 1,
  total: 2,
  currentRef: 't2',
  topics: [
    { ref: 't1', title: 'The problem today', status: 'covered', yours: false, records: [] },
    {
      ref: 't2',
      title: 'Pickup times',
      status: 'active',
      yours: true,
      records: [{ ref: 'f1', kind: 'requirement', text: 'Pick a time when ordering', priority: 'must' }],
    },
  ],
  toSortOut: [{ ref: 'f2', kind: 'conflict', text: '40 loaves or 60?', priority: '', topic: 'Pickup times' }],
  waiting: [{ id, text: 'Do cafes pay monthly?', topic: '' }],
}

describe('the owner’s screens', () => {
  beforeEach(() => {
    queryClient.setQueryData(trpc.owner.project.queryKey({ id }), project as never)
    queryClient.setQueryData(trpc.owner.interview.queryKey({ id }), interview as never)
  })
  afterEach(() => {
    queryClient.clear()
    vi.unstubAllGlobals()
  })

  it('shows how the interview is going on a phone', () => {
    const html = page(`/projects/${id}`)
    for (const words of [
      'last answered just now',
      'of 2 topics done',
      '40 loaves or 60?',
      'Ask Rosa',
      'Talking about it',
      'Add a question',
      'waiting to be asked',
    ]) {
      expect(html).toContain(words)
    }
    expect(html).not.toContain('Pick a time when ordering')
  })

  it('gives one topic its own screen on a phone', () => {
    const html = page(`/projects/${id}?tab=interview&topic=t2`)
    expect(html).toContain('You asked for this topic · Talking about it')
    expect(html).toContain('Must have')
    expect(html).not.toContain('To sort out')
  })

  it('puts the current topic beside the list on a laptop', () => {
    const html = page(`/projects/${id}`, true)
    expect(html).toContain('To sort out')
    expect(html).toContain('Pick a time when ordering')
  })

  it('tells a question set aside from one not answered yet', () => {
    const asked = { topic: '', files: [], answer: null }
    const exchanges = [
      { ...asked, number: 2, question: 'Who bakes?', setAside: false },
      { ...asked, number: 1, question: 'How many loaves?', setAside: true },
    ]
    const sessions = [{ number: 1, startedAt: new Date(), exchanges }]
    queryClient.setQueryData(trpc.owner.transcript.queryKey({ id }), { sessions } as never)
    const html = page(`/projects/${id}?tab=transcript`)
    expect(html).toMatch(/Who bakes\?.*Not answered yet.*How many loaves\?.*Set aside to come back to/)
  })

  /** A project about changes, with the app's summary read and nobody invited yet. */
  const showApp = (lines: object[], mismatches: object[] = []) => {
    const changes = { ...project, project: { ...project.project, kind: 'changes', invitedAt: null, openedAt: null } }
    queryClient.setQueryData(trpc.owner.project.queryKey({ id }), changes as never)
    // Nobody is invited yet, so there is no interview to follow.
    queryClient.setQueryData(trpc.owner.interview.queryKey({ id }), { ...interview, stage: 'none' } as never)
    queryClient.setQueryData(trpc.owner.app.queryKey({ id }), {
      pasted: 'Orders.',
      repo: '',
      files: [],
      revision: 1,
      checkedAt: null,
      reading: false,
      canRead: true,
      summary: { lines, mismatches },
    } as never)
    return page(`/projects/${id}`)
  }

  it('shows the summary of an existing app to check', () => {
    const html = showApp(
      [{ id, section: 'can', text: 'Customers order online.', from: ['Your pasted text'] }],
      [{ id, section: 'can', text: 'They disagree.', claim: 'Orders stop at 40.', answer: '' }],
    )
    for (const words of [
      'The app',
      'Customers order online.',
      'Show where each line came from',
      'It is built',
      'This is right',
    ]) {
      expect(html).toContain(words)
    }
    expect(html).not.toContain('Transcript')
    expect(html).not.toContain('From your pasted text')
  })

  it('links to each part of the summary, and says how much is in it', () => {
    const line = (n: number, section: string) => ({ id: `${section}${n}`, section, text: `Line ${n}.`, from: [] })
    const answered = { id, section: 'can', text: 'They disagree.', claim: 'Orders stop at 40.', answer: 'built' }
    const html = showApp([line(1, 'can'), line(2, 'can'), line(1, 'keeps')], [answered])
    const links = [...html.matchAll(/<a href="#([^"]+)".*?<span[^>]*>(.*?)<\/span><span[^>]*>(.*?)<\/span><\/a>/g)]
    expect(links.map(([, , title, count]) => [title, count])).toEqual([
      ['What people can do', '2 lines'],
      ['What it keeps track of', '1 line'],
      ['What it connects to', 'No lines yet'],
    ])
    for (const [, part, title] of links) expect(html).toMatch(new RegExp(`<h3 id="${part}"[^>]*>${title}</h3>`))
    // Typed by the owner, so there is nothing to show.
    expect(html).not.toContain('where each line came from')
  })

  it('offers to delete the project, and says what goes first', () => {
    expect(page(`/projects/${id}?tab=setup`)).toContain('Delete project')
    const html = renderToStaticMarkup(<DeleteWarning project={project.project} answered={3} />)
    for (const words of ['Delete Bakery pre-orders?', 'Rosa has given 3 answers.', 'You can’t undo it.']) {
      expect(html).toContain(words)
    }
  })

  it('lists what is waiting under the new question', () => {
    const html = page(`/projects/${id}/ask`)
    expect(html).toContain('Ask Rosa something')
    expect(html).toContain('the next time Rosa answers or comes back')
    expect(html).toContain('Do cafes pay monthly?')
  })
})

describe('removing from inside a form', () => {
  it('never submits it', () => {
    const html = renderToStaticMarkup(<Remove what="this line" disabled={false} onRemove={() => {}} />)
    expect(html).toContain('type="button"')
  })
})

describe('the owner’s agent', () => {
  const agent = { address: 'https://example.com/api/mcp', apps: [], events: [] }
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000)
  const show = (data: object) => {
    queryClient.setQueryData(trpc.owner.agent.queryKey(), { ...agent, ...data } as never)
    return page('/agent')
  }
  afterEach(() => {
    queryClient.clear()
    vi.unstubAllGlobals()
  })

  it('opens both ways to connect while nothing is connected', () => {
    const html = show({})
    expect(html).toContain('Nothing yet.')
    expect(html).not.toContain('<details')
    expect(html).toContain('What differs is where the setup is saved.')
    expect(html).toContain('As a connector')
    expect(html).toContain('claude mcp add --scope user --transport http curious-retriever https://example.com/api/mcp')
    expect(html).toContain('claude mcp login curious-retriever')
  })

  it('puts what is connected first, and folds the setup under it', () => {
    const html = show({
      apps: [
        { clientId: 'a', name: 'Claude', connectedAt: hoursAgo(50), lastUsedAt: hoursAgo(2) },
        { clientId: 'b', name: 'Claude Code', connectedAt: hoursAgo(1), lastUsedAt: null },
      ],
      events: [{ id, what: 'Invited rosa@example.com', at: hoursAgo(2), projectId: null }],
    })
    expect(html).toMatch(
      /Last used 2 hours ago.*Not used yet.*<details>.*As a connector.*<details>.*needs_input.*What it did/,
    )
    expect(html).not.toContain('Nothing yet.')
    expect(html.match(/<details>/g)).toHaveLength(2)
    expect(html).toContain('aria-label="Disconnect Claude Code"')
  })
})
