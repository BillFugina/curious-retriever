import { expect, heading, openInvitation, picture, signInAsOwner, test } from './fixtures.js'
import { newInvitation } from './seed.js'
import { MODEL_PORT } from './settings.js'
import { QUESTIONS } from './stand-in.js'

test('the owner’s open page follows what the client does, without polling', async ({ page, browser, request }) => {
  test.setTimeout(90_000)
  const seeded = await newInvitation()
  /** How many pages are listening to the stand-in for Ably. */
  const listeners = async () =>
    Number(await (await request.get(`http://127.0.0.1:${MODEL_PORT}/ably/listeners`)).text())
  // Lets the test jump ahead, to see that time alone asks the server for nothing.
  await page.clock.install()
  await signInAsOwner(page)
  await page.getByRole('link', { name: seeded.name }).click()

  // Nobody has started, so it opens on Setup. Words typed there are not saved yet.
  const note = page.getByRole('textbox', { name: 'Note', exact: true })
  const setup = page.getByRole('link', { name: 'Setup', exact: true })
  await note.fill('Ask about the late fee.')
  await expect.poll(listeners).toBe(1)

  const context = await browser.newContext()
  const client = await context.newPage()
  await openInvitation(client, seeded)
  await expect(page.getByText(/Sam · Opened/)).toBeVisible()
  await client.getByRole('button', { name: 'Start' }).click()
  await client.getByRole('button', { name: 'They ask at the desk' }).click()
  await client.getByRole('button', { name: 'Next question' }).click()
  await expect(heading(client, QUESTIONS[1]!)).toBeVisible()
  await expect(note).toHaveValue('Ask about the late fee.')
  await expect(setup).toHaveAttribute('aria-current', 'page')

  await page.getByRole('link', { name: 'Transcript', exact: true }).click()
  await expect(page.getByText('1 answer over 1 session')).toBeVisible()
  await client.getByRole('textbox', { name: 'Your answer' }).fill('Tools come back late.')
  await client.getByRole('button', { name: 'Next question' }).click()
  await expect(page.getByText('2 answers over 1 session')).toBeVisible()
  await expect(page.getByText('Tools come back late.')).toBeVisible()
  await picture(page, 'transcript-kept-current')

  // With nothing happening, the open page asks for nothing.
  await page.waitForTimeout(1_000)
  let asked = 0
  const count = (sent: { url(): string }) => {
    if (sent.url().includes('/api/trpc/')) asked++
  }
  page.on('request', count)
  await page.clock.fastForward('05:00')
  await page.waitForTimeout(1_000)
  expect(asked).toBe(0)
  page.off('request', count)

  // A read that fails leaves the page, and what was typed, where they are.
  await setup.click()
  await note.fill('Ask about the late fee.')
  await page.route('**/api/trpc/**', (route) => route.abort())
  await client.getByRole('textbox', { name: 'Your answer' }).fill('The volunteers do.')
  await client.getByRole('button', { name: 'Next question' }).click()
  await expect(heading(client, QUESTIONS[3]!)).toBeVisible()
  // Long enough for both retries to fail too.
  await page.waitForTimeout(5_000)
  await expect(note).toHaveValue('Ask about the late fee.')
  await page.unroute('**/api/trpc/**')

  await page.getByRole('link', { name: 'Interview', exact: true }).click()
  await client.getByRole('button', { name: 'I’m done with the interview' }).click()
  await client.getByRole('button', { name: 'Yes, I’m done' }).click()
  const checkIt = client.getByRole('button', { name: 'Check what we wrote' })
  await expect(checkIt).toBeVisible()
  await expect(page.getByText('The interview is over', { exact: false }).first()).toBeVisible()

  await checkIt.click()
  await expect(client.getByText('Checking what we wrote: part 1 of 10')).toBeVisible()
  await expect(page.getByText('Your client has checked 0 of 10 parts.')).toBeVisible()

  for (let part = 1; part <= 10; part++) {
    await expect(client.getByText(`Checking what we wrote: part ${part} of 10`)).toBeVisible()
    await client.getByRole('button', { name: 'Yes, that’s right' }).click()
  }
  await expect(heading(client, 'You’ve checked all 10 parts')).toBeVisible()
  await page.getByRole('button', { name: 'Sign off' }).click()
  await page.getByRole('button', { name: 'Yes, sign it off' }).click()
  await expect(page.getByText(/Version 1, signed off/)).toBeVisible()
  await context.close()

  // Signed off, the page stops listening.
  await expect.poll(listeners).toBe(0)
})
