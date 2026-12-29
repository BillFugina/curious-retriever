import { PART_KEYS, partTitle, PRIORITIES, type Line, type PartKey } from './parts.js'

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

export function toMarkdown({ projectName, clientName, status }: Heading, parts: Record<PartKey, Line[]>): string {
  const body = PART_KEYS.map((key, i) => {
    const lines = parts[key]
    const content = !lines.length
      ? 'Nothing recorded.'
      : key === 'requirements'
        ? requirements(lines)
        : lines.map(bullet).join('\n')
    return `## ${i + 1}. ${partTitle(key)}\n\n${content}`
  })
  const source = `Written from the interview${clientName ? ` with ${flat(clientName)}` : ''}.`
  return `# ${flat(projectName) || 'Software project'}: requirements\n\n${status}. ${source}\n\n${body.join('\n\n')}\n`
}
