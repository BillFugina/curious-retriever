const day = (date: Date) => date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

/** Where an invitation stands, in words. */
export function invitationStatus(project: { invitedAt: Date | null; openedAt: Date | null }): string {
  if (project.openedAt) return `Opened ${day(project.openedAt)}`
  if (project.invitedAt) return `Invited ${day(project.invitedAt)}, not opened yet`
  return 'Not invited yet'
}
