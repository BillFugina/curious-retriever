import type { ProjectKind } from './app-summary.js'

/** The parts of the requirements document, in order. The screens and the server share these. */

export const PARTS = [
  { key: 'problem', title: 'The problem' },
  { key: 'goals', title: 'Goals, and what is left out' },
  { key: 'users', title: 'Who will use it' },
  { key: 'today', title: 'How it works today' },
  { key: 'requirements', title: 'What the app must do' },
  { key: 'data', title: 'What it keeps track of' },
  { key: 'privacy', title: 'Privacy and security' },
  { key: 'connections', title: 'Other tools and messages' },
  { key: 'rollout', title: 'Rollout and success' },
  { key: 'open', title: 'Still open' },
] as const

/**
 * For changes to an app that exists the document is a ranked list instead. Its
 * first part is the list itself, in the order the client gives it.
 */
export const CHANGE_PARTS = [
  { key: 'changes', title: 'Changes, most important first' },
  { key: 'keep', title: 'Keep as it is' },
  { key: 'privacy', title: 'Privacy and security' },
  { key: 'open', title: 'Still open' },
] as const

export type NewPartKey = (typeof PARTS)[number]['key']
export type ChangePartKey = (typeof CHANGE_PARTS)[number]['key']
export type PartKey = NewPartKey | ChangePartKey
export const PART_KEYS = PARTS.map((p) => p.key) as [NewPartKey, ...NewPartKey[]]
export const CHANGE_KEYS = CHANGE_PARTS.map((p) => p.key) as [ChangePartKey, ...ChangePartKey[]]
/** Every key there is. Either kind of document keeps this order. */
export const ALL_KEYS = ['changes', 'keep', ...PART_KEYS] as [PartKey, ...PartKey[]]
export const keysFor = (kind: ProjectKind): readonly PartKey[] => (kind === 'changes' ? CHANGE_KEYS : PART_KEYS)
export const partTitle = (key: string) => [...PARTS, ...CHANGE_PARTS].find((p) => p.key === key)?.title ?? key

/** What one line of the ranked list is. */
export const CHANGE_KINDS = ['New', 'Change', 'Fix'] as const

/** How much each requirement matters, most first. */
export const PRIORITIES = ['Must have', 'Should have', 'Could have'] as const

/** One line of a part. `changed` marks what a correction added or reworded, until it is checked. */
export interface Line {
  label: string
  text: string
  changed?: boolean
}
