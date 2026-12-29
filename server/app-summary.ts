/** What an existing app does today, in plain lines. The screens and the server share these. */

export const PROJECT_KINDS = ['new', 'changes'] as const
export type ProjectKind = (typeof PROJECT_KINDS)[number]

export const APP_SECTIONS = [
  { key: 'can', title: 'What people can do' },
  { key: 'keeps', title: 'What it keeps track of' },
  { key: 'connects', title: 'What it connects to' },
] as const

export type AppSection = (typeof APP_SECTIONS)[number]['key']
export const APP_SECTION_KEYS = APP_SECTIONS.map((s) => s.key) as [AppSection, ...AppSection[]]

export interface AppLine {
  id: string
  section: AppSection
  text: string
  /** The sources it came from, for the owner only. Empty when they typed it. */
  from: string[]
}

/** A line as the client and the interview get it: what it says, and nothing about where it came from. */
export type ShownLine = Pick<AppLine, 'section' | 'text'>

/** Where two sources disagree about whether something is built. Only the owner sees these. */
export interface Mismatch {
  id: string
  /** What disagrees. */
  text: string
  /** The line the summary gains if it turns out to be built. */
  claim: string
  section: AppSection
  answer: '' | 'built' | 'not_built'
}

export interface AppSummary {
  lines: AppLine[]
  mismatches: Mismatch[]
}

/** What pasted text is called, to the model and on the owner's screen. */
export const PASTED = 'Your pasted text'
/** And the repository's source. */
export const CODE = 'The code'

/** As many lines as one summary can hold. */
export const APP_LINES = 80

/** The lines under their headings, as a model is given them. */
export const appToday = (lines: ShownLine[]) =>
  Object.fromEntries(APP_SECTIONS.map((s) => [s.title, lines.filter((l) => l.section === s.key).map((l) => l.text)]))
