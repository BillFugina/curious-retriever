import { expect, heading, openInvitation, picture, signInAsOwner, test } from './fixtures.js'
import { newInvitation } from './seed.js'
import { QUESTIONS } from './stand-in.js'

test('the owner’s open page follows what the client does', async ({ page, browser }) => {
  test.setTimeout(90_000)
  const seeded = await newInvitation()
  // Lets the test jump to the next look, without waiting for it.
  await page.clock.install()
  const look = () => page.clock.fastForward(15_000)
  await signInAsOwner(page)
  await page.getByRole('link', { name: seeded.name }).click()

  // Nobody has started, so it opens on Setup. Words typed there are not saved yet.
  const note = page.getByRole('textbox', { name: 'Note', exact: true })
  const setup = page.getByRole('link', { name: 'Setup', exact: true })
  await note.fill('Ask about the late fee.')

  const context = await browser.newContext()
  const client = await context.newPage()
  await openInvitation(client, seeded)
  await client.getByRole('button', { name: 'Start' }).click()
  await client.getByRole('button', { name: 'They ask at the desk' }).click()
  await client.getByRole('button', { name: 'Next question' }).click()
  await expect(heading(client, QUESTIONS[1]!)).toBeVisible()

  await look()
  await expect(page.getByText(/Sam · Opened/)).toBeVisible()
  await expect(note).toHaveValue('Ask about the late fee.')
  await expect(setup).toHaveAttribute('aria-current', 'page')

  // A look that fails leaves the page, and what was typed, where they are.
  await page.route('**/api/trpc/**', (route) => route.abort())
  await look()
  // Long enough for both retries to fail too.
  await page.waitForTimeout(5_000)
  await expect(note).toHaveValue('Ask about the late fee.')
  await page.unroute('**/api/trpc/**')

  await page.getByRole('link', { name: 'Transcript', exact: true }).click()
  await expect(page.getByText('1 answer over 1 session')).toBeVisible()
  await client.getByRole('textbox', { name: 'Your answer' }).fill('Tools come back late.')
  await client.getByRole('button', { name: 'Next question' }).click()
  await expect(heading(client, QUESTIONS[2]!)).toBeVisible()
  await look()
  await expect(page.getByText('2 answers over 1 session')).toBeVisible()
  await expect(page.getByText('Tools come back late.')).toBeVisible()
  await picture(page, 'transcript-kept-current')

  await page.getByRole('link', { name: 'Interview', exact: true }).click()
  await client.getByRole('button', { name: 'I’m done with the interview' }).click()
  await client.getByRole('button', { name: 'Yes, I’m done' }).click()
  const checkIt = client.getByRole('button', { name: 'Check what we wrote' })
  await expect(checkIt).toBeVisible()
  await look()
  await expect(page.getByText('The interview is over', { exact: false }).first()).toBeVisible()

  await checkIt.click()
  await expect(client.getByText('Checking what we wrote: part 1 of 10')).toBeVisible()
  await look()
  await expect(page.getByText('Your client has checked 0 of 10 parts.')).toBeVisible()

  for (let part = 1; part <= 10; part++) {
    await expect(client.getByText(`Checking what we wrote: part ${part} of 10`)).toBeVisible()
    await client.getByRole('button', { name: 'Yes, that’s right' }).click()
  }
  await expect(heading(client, 'You’ve checked all 10 parts')).toBeVisible()
  await look()
  await page.getByRole('button', { name: 'Sign off' }).click()
  await page.getByRole('button', { name: 'Yes, sign it off' }).click()
  await expect(page.getByText(/Version 1, signed off/)).toBeVisible()
  await context.close()

  // Signed off, the page stops looking.
  await page.waitForTimeout(1_000)
  let looks = 0
  page.on('request', (request) => {
    if (request.url().includes('/api/trpc/')) looks++
  })
  await look()
  await page.waitForTimeout(1_000)
  expect(looks).toBe(0)
})
