import { describe, expect, it } from 'vitest'
import { throwaway } from './throwaway.js'

/** Nothing here connects: each address is turned away, or let through, by its words alone. */
const check = (url: string | undefined) => () => throwaway('TEST_DATABASE_URL', ['test'], url)

describe('the database the tests erase', () => {
  it.each([
    'postgres://localhost:5432/retriever_test',
    'postgresql://me:secret@127.0.0.1/test',
    'postgres://[::1]:5432/retriever-test-2?sslmode=disable',
  ])('can be %s', (url) => {
    expect(check(url)()).toBe(url)
  })

  it.each([
    ['one on another computer', 'postgres://me:secret@ep-x.us-east-1.aws.neon.tech/retriever_test', 'on this computer'],
    ['a host that only starts like this one', 'postgres://localhost.example.com/retriever_test', 'on this computer'],
    ['a host in a parameter', 'postgres://localhost/retriever_test?host=db.example.com', 'in a parameter'],
    ['a developer’s own', 'postgres://me:secret@localhost:5432/retriever', 'the word "test"'],
    ['a name with "test" inside another word', 'postgres://localhost/latest', 'the word "test"'],
    ['a user called test', 'postgres://test:test@localhost/retriever', 'the word "test"'],
    ['no database name', 'postgres://localhost', 'the word "test"'],
    ['another kind of address', 'socket:/var/run?db=retriever_test', 'has to look like'],
    ['something that isn’t an address', 'postgres://me:secret@:x/retriever_test', 'has to look like'],
    ['nothing', undefined, 'has to be set'],
  ])('can’t be %s', (_, url, why) => {
    expect(check(url)).toThrow(why)
    expect(check(url)).not.toThrow('secret')
  })

  it('is never the app’s own', () => {
    expect(process.env.DATABASE_URL).toBe('')
  })
})
