const HERE = ['localhost', '127.0.0.1', '[::1]']

/**
 * The address of a database the tests may erase, or an error that says why this
 * one isn't. It has to be on this computer, with one of `words` in its name.
 * Nothing connects before this has passed, and no message repeats the address:
 * it can hold a password.
 */
export function throwaway(variable: string, words: string[], url = process.env[variable]): string {
  const refuse = (why: string) => new Error(`${variable} ${why} The tests erase it.`)
  const example = `postgres://localhost:5432/retriever_${words[0]}`
  if (!url) throw refuse(`has to be set to a throwaway Postgres database, like ${example}.`)
  // The driver reads other kinds of address differently from this.
  if (!/^postgres(ql)?:\/\//.test(url) || !URL.canParse(url)) throw refuse(`has to look like ${example}.`)
  const { hostname, pathname, searchParams } = new URL(url)
  if (!HERE.includes(hostname)) throw refuse(`has to be on this computer, not ${hostname || 'unnamed'}.`)
  // The driver takes these over the address above.
  if (searchParams.has('host') || searchParams.has('hostaddr')) throw refuse('can’t name its host in a parameter.')
  // A developer's own database is on this computer too. Whole words, so "latest" isn't "test".
  const named = pathname.toLowerCase().split(/[^a-z0-9]+/)
  if (!words.some((word) => named.includes(word))) {
    throw refuse(`has to name a database with the word "${words.join('" or "')}" in it, like retriever_${words[0]}.`)
  }
  return url
}
