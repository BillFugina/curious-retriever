const day = (date: Date) => date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

/** Where an invitation stands, in words. */
export function invitationStatus(project: { invitedAt: Date | null; openedAt: Date | null }): string {
  if (project.openedAt) return `Opened ${day(project.openedAt)}`
  if (project.invitedAt) return `Invited ${day(project.invitedAt)}, not opened yet`
  return 'Not invited yet'
}

/**
 * What the owner can call a project, best first. Only the address is sure to be
 * there, so the first entry is the title and the second, if any, goes under it.
 */
export function projectLabels(project: { name: string; clientName: string; clientEmail: string }): string[] {
  return [project.name, project.clientName, project.clientEmail].filter(Boolean)
}
