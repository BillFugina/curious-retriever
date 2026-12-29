/** A link to a repository on GitHub, as the owner might paste it. The screens and the server share this. */

const LINK =
  /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/|git@github\.com:)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?(?:[/?#].*)?$/

/** "owner/name", or null when it isn't a repository on GitHub. */
export function parseRepo(link: string): string | null {
  const found = LINK.exec(link.trim())
  if (!found) return null
  const [, owner, name] = found
  return name === '.' || name === '..' ? null : `${owner}/${name}`
}
