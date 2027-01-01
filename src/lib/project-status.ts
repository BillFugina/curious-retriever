import type { inferRouterOutputs } from '@trpc/server'
import { ago } from '@/lib/ago'
import type { AppRouter } from '../../server/router'

type Listed = inferRouterOutputs<AppRouter>['owner']['projects'][number]

const day = (date: Date) => date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

/** Where an invitation stands, in words. */
export function invitationStatus(project: { invitedAt: Date | null; openedAt: Date | null }): string {
  if (project.openedAt) return `Opened ${day(project.openedAt)}`
  if (project.invitedAt) return `Invited ${day(project.invitedAt)}, not opened yet`
  return 'Not invited yet'
}

/** How long ago a started interview was last answered, to go inside a line. */
export const answeredLine = ({ lastAnsweredAt }: { lastAnsweredAt: Date | null }) =>
  lastAnsweredAt ? `last answered ${ago(lastAnsweredAt)}` : 'started, no answers yet'

export const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1)

/**
 * What the owner can call a project, best first. Only the address is sure to be
 * there, so the first entry is the title and the second, if any, goes under it.
 */
export function projectLabels(project: { name: string; clientName: string; clientEmail: string }): string[] {
  return [project.name, project.clientName, project.clientEmail].filter(Boolean)
}

export interface Chip {
  text: string
  /** Who it's waiting for. Nobody, when nothing is under way. */
  turn: 'owner' | 'client' | 'nobody'
}

/** What a project's card says under its name. */
export interface Standing {
  /** Everything that waits for the owner, or else the stage it's at. */
  chips: Chip[]
  /** The last thing that happened. Empty when a chip says it. */
  activity: string
  /** How far along that stage is. The bar shows `done` and then `open`, out of `total`. */
  progress: { text: string; bar?: { done: number; open: number; total: number } } | null
}

export function standingOf(project: Listed): Standing {
  const { document } = project
  if (document?.signedOffAt) {
    return {
      chips: [{ text: `Signed off ${day(document.signedOffAt)}`, turn: 'nobody' }],
      activity: '',
      progress: null,
    }
  }
  const waiting = waitingForOwner(project)
  return {
    chips: waiting.length ? waiting.map((text) => ({ text, turn: 'owner' })) : [stageOf(project)],
    activity: lastActivity(project),
    progress: progressOf(project),
  }
}

function waitingForOwner({ document, interview, toSortOut, appToCheck }: Listed): string[] {
  const waiting: string[] = []
  // Once the interview is over, the document is about the app as it was confirmed.
  if (appToCheck && interview !== 'finished') waiting.push('App summary to check')
  if (document && document.checked === document.total) waiting.push('Ready to sign off')
  if (toSortOut) waiting.push(`${toSortOut} to sort out`)
  return waiting
}

function stageOf({ kind, document, interview, invitedAt, openedAt }: Listed): Chip {
  if (document) return { text: kind === 'changes' ? 'Checking the list' : 'Checking the document', turn: 'client' }
  if (interview === 'finished') return { text: 'Interview over', turn: 'client' }
  if (interview === 'open') return { text: 'Interviewing', turn: 'client' }
  if (openedAt) return { text: 'Opened, not started', turn: 'nobody' }
  return { text: invitedAt ? 'Invited, not opened' : 'Not invited yet', turn: 'nobody' }
}

function lastActivity(project: Listed): string {
  const { document, interview, createdAt, invitedAt, openedAt, clientSeenAt } = project
  const seen = clientSeenAt ?? openedAt
  if (document) return seen ? `Last here ${ago(seen)}` : ''
  if (interview !== 'none') return sentence(answeredLine(project))
  if (openedAt) return `Opened ${day(openedAt)}`
  return invitedAt ? `Invited ${day(invitedAt)}` : `Created ${day(createdAt)}`
}

function progressOf({ kind, document, interview, topics }: Listed): Standing['progress'] {
  if (document) {
    const { checked, total } = document
    // A list of changes takes one yes to all of it.
    if (kind === 'changes') return { text: checked === total ? 'List confirmed' : 'List not confirmed yet' }
    return { text: `${checked} of ${total} parts checked`, bar: { done: checked, open: 0, total } }
  }
  if (interview === 'none') return null
  const { covered, open, total } = topics
  return {
    text: `${covered} of ${total} topics covered${open ? `, ${open} left open` : ''}`,
    bar: { done: covered, open, total },
  }
}
