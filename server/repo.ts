import { gunzipSync } from 'node:zlib'
import { parseRepo } from './repo-link.js'

/**
 * Reads a public GitHub repository into one text for the reader: the files that
 * say what the app does, and a list of the rest.
 *
 * Only ever fetched from GitHub's download host, at an address built here from
 * the owner and name. Files that tend to hold secrets or people's records are
 * never read, and anything shaped like a key is blanked.
 */

export class RepoProblem extends Error {}

const DOWNLOAD_MS = 30_000
const MAX_DOWNLOAD = 25 * 1024 * 1024
const MAX_UNPACKED = 150 * 1024 * 1024
/** About 140,000 tokens of code, so one reading costs around a dollar. */
export const REPO_CHARS = 500_000
const FILE_CHARS = 30_000
/** A bigger file is usually generated. It is named as not shown rather than read. */
const MAX_FILE_BYTES = 500 * 1024
/** How much of the whole goes to naming the files that aren't shown. */
const LIST_CHARS = 20_000

const SKIP_DIRS =
  /(^|\/)(node_modules|vendor|dist|build|out|coverage|target|venv|__pycache__|Pods|bin|obj|meta|\.[^/]+|fixtures|seeds?|testdata|test-data|__snapshots__)\//i
const CODE =
  /\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|py|rb|go|rs|java|kt|swift|cs|cshtml|razor|php|dart|scala|ex|exs|erb|heex|sql|prisma|graphql|html|md|mdx)$/i
/** Other data files are left alone: they can hold anything, including people's records. */
const MANIFEST = /(^|\/)(package\.json|composer\.json|pyproject\.toml|Cargo\.toml|go\.mod|Gemfile|requirements\.txt)$/
const SKIP_FILES = /(\.min\.[a-z]+$|\.d\.ts$|(^|\/)seed[^/]*$|(^|\/)\.[^/]+$)/i

const readable = (path: string) =>
  !SKIP_DIRS.test(path) && !SKIP_FILES.test(path) && (CODE.test(path) || MANIFEST.test(path))

/** Lower goes first, so what's cut for length matters least. */
function rank(path: string) {
  if (/(^|\/)(tests?|spec|__tests__)\/|[._-](test|spec)\.[a-z]+$/i.test(path)) return 6
  // Nor do tools and setup say much about it, or the history of a database whose schema is shown.
  if (/^(bench|scripts)\/|\.config\.[a-z]+$|(^|\/)(drizzle|migrations?|migrate)\/.*\.sql$/i.test(path)) return 6
  if (/^readme[^/]*$|^docs?\//i.test(path)) return 0
  if (MANIFEST.test(path)) return 1
  if (/schema|model|entit|prisma|migration/i.test(path)) return 2
  if (/(^|\/)(pages|screens|views|routes|app)\//i.test(path) || /rout/i.test(path)) return 3
  if (/(^|\/)(server|api|handlers|services|controllers)\//i.test(path)) return 4
  return 5
}

const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(sk|rk|pk)[-_](live|test|ant|proj)[-_][A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+(?=@)/g,
]

export const blankSecrets = (text: string) =>
  SECRETS.reduce((found, secret) => found.replace(secret, '[removed]'), text)

/** The regular files in a tar archive, with the archive's one top folder taken off their names. */
export function* filesIn(tar: Buffer): Generator<{ path: string; data: Buffer }> {
  const field = (at: number, length: number) => {
    const raw = tar.subarray(at, at + length)
    const end = raw.indexOf(0)
    return raw.subarray(0, end < 0 ? length : end).toString('utf8')
  }
  /** A longer name than a header holds, given just before its file. */
  let longName = ''
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const size = parseInt(field(at + 124, 12).trim() || '0', 8)
    if (!Number.isFinite(size) || size < 0) throw new RepoProblem('unreadable archive')
    const type = String.fromCharCode(tar[at + 156]!)
    const data = tar.subarray(at + 512, at + 512 + size)
    const prefix = field(at + 345, 155)
    const name = longName || (prefix ? `${prefix}/${field(at, 100)}` : field(at, 100))
    at += 512 + Math.ceil(size / 512) * 512
    if (type === 'L') {
      longName = data.toString('utf8').replace(/\0.*$/s, '')
      continue
    }
    if (type === 'x') {
      longName = /\d+ path=([^\n]*)\n/.exec(data.toString('utf8'))?.[1] ?? ''
      continue
    }
    longName = ''
    if (type !== '0' && type !== '\0') continue
    const path = name.slice(name.indexOf('/') + 1)
    if (path) yield { path, data }
  }
}

/** Names of files that aren't shown, as many as fit. */
function unseen(paths: string[]) {
  if (!paths.length) return 'Every source file is shown.'
  let list = ''
  let listed = 0
  while (listed < paths.length && list.length + paths[listed]!.length < LIST_CHARS) list += `\n${paths[listed++]}`
  const more = listed < paths.length ? `\n… and ${paths.length - listed} more` : ''
  return `${paths.length} source files didn’t fit and are not shown:${list}${more}`
}

/** The text the reader is given, never much over `REPO_CHARS`. */
export function digest(tar: Buffer): string {
  const found: { path: string; data: Buffer }[] = []
  const left: string[] = []
  for (const file of filesIn(tar)) {
    if (!readable(file.path) || !file.data.length) continue
    if (file.data.length > MAX_FILE_BYTES) left.push(file.path)
    else if (!file.data.includes(0)) found.push(file)
  }
  if (!found.length) throw new RepoProblem('There’s no code we can read in that repository.')
  const order = found.sort(
    (a, b) =>
      rank(a.path) - rank(b.path) ||
      a.path.split('/').length - b.path.split('/').length ||
      a.path.localeCompare(b.path),
  )

  let room = REPO_CHARS - LIST_CHARS
  const shown: string[] = []
  for (const { path, data } of order) {
    const text = blankSecrets(data.toString('utf8'))
    const body = text.length > FILE_CHARS ? `${text.slice(0, FILE_CHARS)}\n… (cut here)` : text
    // The heading and the gap count too: many small files are mostly those.
    const part = `=== ${path} ===\n${body}\n\n`
    if (part.length > room) {
      left.push(path)
      continue
    }
    room -= part.length
    shown.push(part)
  }
  return `${unseen(left)}\n\n${shown.join('')}`
}

async function download(url: string, fetcher: typeof fetch): Promise<Buffer> {
  const response = await fetcher(url, { signal: AbortSignal.timeout(DOWNLOAD_MS) })
  if (response.status === 404) throw new RepoProblem('private-or-missing')
  if (response.status === 429 || response.status === 403) {
    throw new RepoProblem('GitHub is busy. Try again in a minute.')
  }
  if (!response.ok || !response.body) throw new RepoProblem('GitHub didn’t answer. Try again in a minute.')
  const chunks: Uint8Array[] = []
  let total = 0
  // Counted as it arrives, so a huge repository is dropped before it is all held.
  for await (const chunk of response.body) {
    total += chunk.length
    if (total > MAX_DOWNLOAD) throw new RepoProblem('That repository is too big to read.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/** `repo` is "owner/name", as `parseRepo` gives it. */
export async function readRepo(repo: string, fetcher: typeof fetch = fetch): Promise<string> {
  const missing = `We couldn’t open github.com/${repo}. It may be private, or the link has a typo.`
  try {
    if (parseRepo(repo) !== repo) throw new RepoProblem(missing)
    const zipped = await download(`https://codeload.github.com/${repo}/tar.gz/HEAD`, fetcher)
    return digest(gunzipSync(zipped, { maxOutputLength: MAX_UNPACKED }))
  } catch (error) {
    if (error instanceof RepoProblem) {
      throw error.message === 'private-or-missing' ? new RepoProblem(missing) : error
    }
    console.error('[repo] failed:', error)
    throw new RepoProblem(`We couldn’t read github.com/${repo}. Try again in a minute.`)
  }
}
