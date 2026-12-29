import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { parseRepo } from '../server/repo-link.js'
import { blankSecrets, readRepo, REPO_CHARS } from '../server/repo.js'
import { download, tar } from './tar.js'

describe('a repository link', () => {
  it.each([
    'github.com/rosa/bakery',
    'https://github.com/rosa/bakery',
    'https://github.com/rosa/bakery.git',
    'https://www.github.com/rosa/bakery/tree/main/src',
    'git@github.com:rosa/bakery.git',
    ' rosa/bakery/ ',
  ])('understands %s', (link) => {
    expect(parseRepo(link)).toBe('rosa/bakery')
  })

  it.each(['', 'bakery', 'https://gitlab.com/rosa/bakery', 'https://evil.test/github.com/a/b', 'rosa/..'])(
    'refuses %s',
    (link) => {
      expect(parseRepo(link)).toBeNull()
    },
  )
})

describe('reading a repository', () => {
  const long = `src/${'deeply-named-folder/'.repeat(6)}screen.tsx`
  const files = {
    'README.md': 'Bakery orders.',
    'package.json': '{"name":"bakery"}',
    'src/pages/order.tsx': 'export const Order = () => null',
    [long]: 'a long name',
    '.env': 'SECRET=hunter2',
    'config/.env.production': 'SECRET=hunter3',
    'node_modules/x/index.js': 'dependency',
    'src/seed.ts': 'rosa@example.com',
    'data/customers.json': '[{"name":"A Person"}]',
    'orders.csv': 'A Person,4',
    'logo.png': 'png',
  }

  it('reads what says what the app does, and nothing that may hold secrets or records', async () => {
    const urls: string[] = []
    const fetcher = (async (url: string) => {
      urls.push(url)
      return download(files)
    }) as unknown as typeof fetch
    const text = await readRepo('rosa/bakery', fetcher)
    expect(urls).toEqual(['https://codeload.github.com/rosa/bakery/tar.gz/HEAD'])
    for (const words of ['Bakery orders.', '=== package.json ===', '=== src/pages/order.tsx ===', `=== ${long} ===`]) {
      expect(text).toContain(words)
    }
    expect(text.indexOf('README.md')).toBeLessThan(text.indexOf('src/pages/order.tsx'))
    for (const words of ['hunter', 'dependency', 'rosa@example.com', 'A Person', 'logo.png']) {
      expect(text).not.toContain(words)
    }
  })

  it('stops at its length, and lists what did not fit', async () => {
    const big = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`src/part${String(i).padStart(2, '0')}.ts`, 'x'.repeat(29_000)]),
    )
    const text = await readRepo('rosa/bakery', (async () => download(big)) as unknown as typeof fetch)
    expect(text).toContain('source files didn’t fit')
    expect(text).toContain('src/part19.ts')
    expect(text).not.toContain('=== src/part19.ts ===')
    expect(text.length).toBeLessThan(REPO_CHARS + 2_000)
  })

  it('counts headings and the list of unshown files in its length', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 10_000 }, (_, i) => [`src/a-rather-long-folder-name/another-one/file${i}.ts`, 'x']),
    )
    const text = await readRepo('rosa/bakery', (async () => download(many)) as unknown as typeof fetch)
    expect(text.length).toBeLessThanOrEqual(REPO_CHARS + 500)
    expect(text).toContain('source files didn’t fit')
    expect(text).toMatch(/… and \d+ more/)
  })

  it('names a file too big to read, so nothing looks missing', async () => {
    const files = { 'README.md': 'Bakery.', 'src/huge.ts': 'y'.repeat(600 * 1024) }
    const text = await readRepo('rosa/bakery', (async () => download(files)) as unknown as typeof fetch)
    expect(text).toContain('1 source files didn’t fit and are not shown:\nsrc/huge.ts')
    expect(text).not.toContain('yyyy')
  })

  it('says what is wrong in words', async () => {
    const answer = (response: Response) => (async () => response) as unknown as typeof fetch
    await expect(readRepo('rosa/gone', answer(new Response('', { status: 404 })))).rejects.toThrow(
      'We couldn’t open github.com/rosa/gone. It may be private',
    )
    await expect(readRepo('rosa/busy', answer(new Response('', { status: 429 })))).rejects.toThrow('GitHub is busy')
    await expect(readRepo('rosa/odd', answer(new Response('not an archive')))).rejects.toThrow('We couldn’t read')
    await expect(readRepo('rosa/pictures', answer(new Response(gzipSync(tar({ 'a.png': 'x' })))))).rejects.toThrow(
      'no code we can read',
    )
  })

  it('blanks anything shaped like a key', () => {
    const made = [
      `sk-ant-${'a1B2'.repeat(8)}`,
      `ghp_${'a1B2'.repeat(9)}`,
      `AKIA${'ABCD'.repeat(4)}`,
      'postgres://app:s3cretpass@db.test/x',
    ]
    const text = blankSecrets(made.join('\n'))
    expect(text).not.toContain('a1B2')
    expect(text).not.toContain('s3cretpass')
    expect(text).toContain('postgres://app:[removed]@db.test/x')
  })
})
