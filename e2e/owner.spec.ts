import { expect, heading, picture, signInAsOwner, test } from './fixtures.js'
import { connectAgents, readyToSign } from './seed.js'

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

test('the agent page opens on what is connected, and on the setup once nothing is', async ({ page }) => {
  await signInAsOwner(page)
  await connectAgents()
  await page.getByRole('link', { name: 'Your agent' }).click()
  await expect(heading(page, 'Your agent')).toBeVisible()
  await expect(page.getByText(/^Last used just now/)).toBeInViewport()
  await expect(page.getByText(/^Not used yet/)).toBeVisible()
  const steps = page.getByRole('heading', { name: 'As a connector' })
  await expect(steps).toBeHidden()
  await picture(page, 'agent-connected')

  await page.getByText('Connect Claude somewhere else').click()
  await expect(steps).toBeVisible()
  await expect(page.getByText('Start Claude Code like this:')).toBeHidden()

  await page.getByRole('button', { name: 'Disconnect Claude', exact: true }).click()
  await page.getByRole('button', { name: 'Yes, disconnect' }).click()
  await expect(page.getByText(/^Last used/)).toHaveCount(0)
  // One is left, so the steps stay as they were.
  await expect(page.getByText('Connect Claude somewhere else')).toBeVisible()
  await expect(steps).toBeVisible()

  await page.getByRole('button', { name: 'Disconnect Claude Code' }).click()
  await page.getByRole('button', { name: 'Yes, disconnect' }).click()
  await expect(page.getByText(/^Nothing yet/)).toBeVisible()
  await expect(steps).toBeVisible()
  await expect(page.getByText('Start Claude Code like this:')).toBeVisible()
  await picture(page, 'agent-not-connected')
})
