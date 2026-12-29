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

export type PartKey = (typeof PARTS)[number]['key']
export const PART_KEYS = PARTS.map((p) => p.key) as [PartKey, ...PartKey[]]
export const partTitle = (key: string) => PARTS.find((p) => p.key === key)?.title ?? key

/** How much each requirement matters, most first. */
export const PRIORITIES = ['Must have', 'Should have', 'Could have'] as const

/** One line of a part. `changed` marks what a correction added or reworded, until it is checked. */
export interface Line {
  label: string
  text: string
  changed?: boolean
}
