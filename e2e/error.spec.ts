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
  const asked = (url: URL) => url.pathname.split('/').at(-1)!.split(',')
  /** The real answer to one procedure, swapped for `json`, until the returned function is called. */
  const garble = async (procedure: string, json: unknown) => {
    const matches = (url: URL) => asked(url).includes(procedure)
    await page.route(matches, async (route) => {
      const response = await route.fetch()
      const answers = (await response.json()) as { result: { data: { json: unknown } } }[]
      answers[asked(new URL(route.request().url())).indexOf(procedure)]!.result.data = { json }
      await route.fulfill({ response, json: answers })
    })
    return () => page.unroute(matches)
  }
  // The rest is as it should be, so nothing but the name can fail.
  const mend = await garble('owner.projects', [
    {
      id: seeded.id,
      name: { [seeded.clientEmail]: true },
      clientName: '',
      interview: 'open',
      topics: { covered: 0, open: 0, total: 1 },
    },
  ])
  await page.reload()

  await expect(heading(page, 'Something went wrong')).toBeVisible()
  await expect(page.locator('body')).not.toContainText(secret)
  await expect(page.locator('body')).not.toContainText('react.dev/errors')
  await picture(page, 'error')

  await mend()
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(heading(page, 'Your projects')).toBeVisible()

  // Away from the start page, the two buttons go to different places.
  await garble('owner.project', null)
  await page.getByRole('link', { name: seeded.name }).click()
  await expect(heading(page, 'Something went wrong')).toBeVisible()

  // Trying again stays where they were. The page it replaces says the same, so wait for the new one.
  const reloaded = page.waitForEvent('load')
  await page.getByRole('button', { name: 'Try again' }).click()
  await reloaded
  await expect(heading(page, 'Something went wrong')).toBeVisible()
  await expect(page).toHaveURL(`/projects/${seeded.id}`)

  await page.getByRole('button', { name: 'Go to your start page' }).click()
  await expect(page).toHaveURL('/')
  await expect(heading(page, 'Your projects')).toBeVisible()

  // The boundary caught it, so nothing was left unhandled.
  expect(pageErrors).toEqual([])
})
