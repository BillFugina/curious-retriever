import { QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { standingOf } from '@/lib/project-status'
import { queryClient, trpc } from '@/lib/trpc'
import { Projects } from '@/pages/owner/projects'

type Listed = Parameters<typeof standingOf>[0]

const HOUR = 60 * 60 * 1000
const ago = (hours: number) => new Date(Date.now() - hours * HOUR)
/** Noon, so it is the same day wherever the tests run. */
const dec = (day: number) => new Date(2026, 11, day, 12)

const project: Listed = {
  id: '00000000-0000-4000-8000-000000000000',
  name: 'Vet clinic reminders',
  kind: 'new',
  clientName: 'Priya Shah',
  clientEmail: 'priya@example.com',
  createdAt: dec(27),
  invitedAt: null,
  openedAt: null,
  clientSeenAt: null,
  interview: 'none',
  lastAnsweredAt: null,
  topics: { covered: 0, open: 0, total: 12 },
  toSortOut: 0,
  document: null,
  appToCheck: false,
}
const invited = { ...project, invitedAt: dec(28) }
const opened = { ...invited, openedAt: dec(29), clientSeenAt: dec(29) }
const going: Listed = {
  ...opened,
  interview: 'open',
  lastAnsweredAt: ago(2),
  clientSeenAt: ago(1),
  topics: { covered: 7, open: 0, total: 12 },
}
const over: Listed = { ...going, interview: 'finished', topics: { covered: 11, open: 1, total: 12 } }
const checking: Listed = { ...over, clientSeenAt: ago(3), document: { checked: 4, total: 10, signedOffAt: null } }

/** A project's standing on one line, the chips in brackets, so a table of them can be read. */
function said(some: Listed) {
  const { chips, activity, progress } = standingOf(some)
  return [...chips.map((c) => `[${c.text}: ${c.turn}]`), activity, progress?.text].filter(Boolean).join(' ')
}

describe('what a project’s card says', () => {
  it.each<[string, Listed, string]>([
    ['not invited', project, '[Not invited yet: nobody] Created Dec 27'],
    ['invited', invited, '[Invited, not opened: nobody] Invited Dec 28'],
    ['opened', opened, '[Opened, not started: nobody] Opened Dec 29'],
    [
      'started',
      { ...going, lastAnsweredAt: null, topics: project.topics },
      '[Interviewing: client] Started, no answers yet 0 of 12 topics covered',
    ],
    ['going', going, '[Interviewing: client] Last answered 2 hours ago 7 of 12 topics covered'],
    [
      'something to sort out',
      { ...going, toSortOut: 2 },
      '[2 to sort out: owner] Last answered 2 hours ago 7 of 12 topics covered',
    ],
    [
      'over, with no document yet',
      over,
      '[Interview over: client] Last answered 2 hours ago 11 of 12 topics covered, 1 left open',
    ],
    [
      'the document being checked',
      checking,
      '[Checking the document: client] Last here 3 hours ago 4 of 10 parts checked',
    ],
    [
      'all of it checked, and a question still open',
      { ...checking, toSortOut: 1, document: { checked: 10, total: 10, signedOffAt: null } },
      '[Ready to sign off: owner] [1 to sort out: owner] Last here 3 hours ago 10 of 10 parts checked',
    ],
    [
      'signed off',
      { ...checking, toSortOut: 1, document: { checked: 10, total: 10, signedOffAt: dec(30) } },
      '[Signed off Dec 30: nobody]',
    ],
  ])('%s', (_, some, words) => expect(said(some)).toBe(words))

  it.each<[string, Listed, string]>([
    ['the app’s summary to check', { ...project, appToCheck: true }, '[App summary to check: owner] Created Dec 27'],
    [
      'going',
      { ...going, topics: { covered: 1, open: 0, total: 3 } },
      '[Interviewing: client] Last answered 2 hours ago 1 of 3 topics covered',
    ],
    [
      'the list being checked, whatever the summary says by then',
      { ...checking, appToCheck: true, document: { checked: 0, total: 4, signedOffAt: null } },
      '[Checking the list: client] Last here 3 hours ago List not confirmed yet',
    ],
    [
      'the list confirmed',
      { ...checking, document: { checked: 4, total: 4, signedOffAt: null } },
      '[Ready to sign off: owner] Last here 3 hours ago List confirmed',
    ],
  ])('for changes to an app: %s', (_, some, words) => expect(said({ ...some, kind: 'changes' })).toBe(words))
})

describe('“Your projects”', () => {
  afterEach(() => queryClient.clear())

  const trials = { open: true, ready: true, requests: [], today: 1, daily: 5, spentUsd: 2, monthlyUsd: 20 }
  function words(projects: Listed[], over: Partial<typeof trials> = {}) {
    queryClient.setQueryData(trpc.owner.projects.queryKey(), projects)
    queryClient.setQueryData(trpc.owner.trials.queryKey(), { ...trials, ...over })
    return renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <Projects />
        </MemoryRouter>
      </QueryClientProvider>,
    ).replace(/<[^>]+>/g, '|')
  }

  it('puts where a project stands under its name', () => {
    const page = words([{ ...going, toSortOut: 2 }])
    for (const line of [
      '|Vet clinic reminders|',
      '|Priya Shah · Last answered 2 hours ago|',
      '|2 to sort out|',
      '|7 of 12 topics covered|',
    ]) {
      expect(page).toContain(line)
    }
  })

  it('leaves out what it doesn’t know, for a project with only an address', () => {
    const page = words([{ ...project, name: '', clientName: '' }])
    expect(page).toContain('|priya@example.com|')
    expect(page).toContain('|Created Dec 27|')
  })

  it.each([
    ['on', {}, 'Strangers can try it.'],
    ['off', { open: false }, 'Nobody new can try it.'],
    ['on', { today: 5 }, 'Today’s tries are used up, so nobody new can try it until later.'],
    ['on', { spentUsd: 20 }, 'This month’s money is used up, so nobody new can try it until next month.'],
    ['on', { ready: false }, 'Nobody can try it until the model key is set.'],
  ])('says the public trial is %s, and what that means: %o', (state, over, meaning) => {
    const page = words([], over)
    expect(page).toContain(`Public trial is ${state}|`)
    expect(page).toContain(`|${meaning}|`)
  })
})
