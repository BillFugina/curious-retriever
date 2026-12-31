import { expect, heading, picture, signInAsOwner, test } from './fixtures.js'
import { readyToSign } from './seed.js'

/** A page that can't draw what the server sent: the closest a test in a browser gets to a bug in a screen. */
test('a page that fails shows a plain message and a way back', async ({ page, pageErrors }) => {
  const seeded = await readyToSign()
  await signInAsOwner(page)

  // A project's name arrives as something that can't be drawn, keyed by the client's address. React's
  // own message for that repeats the key, so the address is in the error. The production build encodes
  // it there, so what's looked for is the part before the "@", which is left as it is.
  const secret = seeded.clientEmail.split('@')[0]!
  const lists = (url: URL) => url.pathname.includes('owner.projects')
  /** The real answer, with the list of projects swapped for `json`. */
  const garble = (json: unknown) =>
    page.route(lists, async (route) => {
      const response = await route.fetch()
      const answers = (await response.json()) as { result: { data: { json: unknown } } }[]
      const at = new URL(route.request().url()).pathname.split('/').at(-1)!.split(',').indexOf('owner.projects')
      answers[at]!.result.data = { json }
      await route.fulfill({ response, json: answers })
    })
  await garble([{ id: seeded.id, name: { [seeded.clientEmail]: true }, clientName: '' }])
  await page.reload()

  await expect(heading(page, 'Something went wrong')).toBeVisible()
  await expect(page.locator('body')).not.toContainText(secret)
  await expect(page.locator('body')).not.toContainText('react.dev/errors')
  await picture(page, 'error')

  await page.unroute(lists)
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(heading(page, 'Your projects')).toBeVisible()

  await garble(null)
  await page.reload()
  await expect(heading(page, 'Something went wrong')).toBeVisible()
  await page.unroute(lists)
  await page.getByRole('button', { name: 'Go to your start page' }).click()
  await expect(heading(page, 'Your projects')).toBeVisible()

  // The boundary caught it, so nothing was left unhandled.
  expect(pageErrors).toEqual([])
})
