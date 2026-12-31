import { expect, heading, picture, signInAsOwner, test } from './fixtures.js'
import { readyToSign } from './seed.js'

test('the owner reads a checked document and signs it off', async ({ page }) => {
  const seeded = await readyToSign()
  await signInAsOwner(page)
  await picture(page, 'projects')

  await page.getByRole('link', { name: seeded.name }).click()
  await expect(heading(page, seeded.name)).toBeVisible()
  await picture(page, 'project')

  await page.getByRole('link', { name: 'Transcript', exact: true }).click()
  await expect(page.getByText('Tools come back late and nobody notices for weeks.')).toBeVisible()
  await page.getByRole('link', { name: 'Interview', exact: true }).click()

  // Leaving each of these once left a blank page.
  await page.getByRole('link', { name: 'Add a question' }).click()
  await expect(heading(page, 'Ask Sam something')).toBeVisible()
  await page.getByRole('link', { name: 'Cancel' }).click()
  await expect(heading(page, seeded.name)).toBeVisible()
  if (test.info().project.name === 'phone') {
    await page.locator('a[href*="topic="]').first().click()
    await page.getByRole('link', { name: `‹ ${seeded.name}` }).click()
    await expect(heading(page, seeded.name)).toBeVisible()
  }

  await page.getByRole('button', { name: 'Sign off' }).click()
  await page.getByRole('button', { name: 'Yes, sign it off' }).click()
  await expect(page.getByText(/Version 1, signed off/)).toBeVisible()

  await page.getByRole('link', { name: 'All projects' }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(heading(page, 'Get your software idea written down')).toBeVisible()
})
