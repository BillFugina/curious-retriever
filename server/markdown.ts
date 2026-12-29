import { APP_SECTIONS, type ShownLine } from './app-summary.js'
import { CHANGE_KEYS, PART_KEYS, partTitle, PRIORITIES, type Line, type PartKey } from './parts.js'

/** The document as a file for the owner, and later for a coding agent. */

const flat = (text: string) => text.replace(/\s+/g, ' ').trim()
const bullet = ({ label, text }: Line) => (label ? `- **${flat(label)}:** ${flat(text)}` : `- ${flat(text)}`)

/** Requirements are numbered and grouped, so they can be referred to. */
function requirements(lines: Line[]) {
  let number = 0
  return [...PRIORITIES, '']
    .flatMap((priority) => {
      const some = lines.filter((l) =>
        priority ? l.label === priority : !(PRIORITIES as readonly string[]).includes(l.label),
      )
      if (!some.length) return []
      const list = some.map((l) => `- **R${++number}.** ${flat(l.text)}`)
      return [`### ${priority || 'Other'}\n\n${list.join('\n')}`]
    })
    .join('\n\n')
}

export interface Heading {
  projectName: string
  clientName: string
  /** Where the version stands, such as "Version 1, signed off Dec 29, 2026". */
  status: string
}

/** The ranked list keeps its numbers, so a change can be referred to. */
const ranked = (lines: Line[]) => lines.map((l, i) => `${i + 1}. **${flat(l.label)}:** ${flat(l.text)}`).join('\n')

/** What the app did when the list was made, for whoever builds the changes. */
function today(app: ShownLine[]) {
  const sections = APP_SECTIONS.flatMap(({ key, title }) => {
    const some = app.filter((l) => l.section === key)
    return some.length ? [`### ${title}\n\n${some.map((l) => `- ${flat(l.text)}`).join('\n')}`] : []
  })
  return `## What it does today\n\n${sections.join('\n\n') || 'Nothing recorded.'}`
}

/** With `app`, what an existing app does today, the document is a list of changes to it. */
export function toMarkdown(
  { projectName, clientName, status }: Heading,
  parts: Partial<Record<PartKey, Line[]>>,
  app?: ShownLine[],
): string {
  const body = (app ? CHANGE_KEYS : PART_KEYS).map((key: PartKey, i) => {
    const lines = parts[key] ?? []
    const content = !lines.length
      ? 'Nothing recorded.'
      : key === 'requirements'
        ? requirements(lines)
        : key === 'changes'
          ? ranked(lines)
          : lines.map(bullet).join('\n')
    return `## ${app ? '' : `${i + 1}. `}${partTitle(key)}\n\n${content}`
  })
  if (app) body.unshift(today(app))
  const source = `Written from the interview${clientName ? ` with ${flat(clientName)}` : ''}.`
  const title = app
    ? `${flat(projectName) || 'The app'}: changes`
    : `${flat(projectName) || 'Software project'}: requirements`
  return `# ${title}\n\n${status}. ${source}\n\n${body.join('\n\n')}\n`
}
