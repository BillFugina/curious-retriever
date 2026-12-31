import { expect, heading, openInvitation, picture, test } from './fixtures.js'
import { newInvitation } from './seed.js'
import { QUESTIONS } from './stand-in.js'

test('a client goes from invitation to a checked document', async ({ page }) => {
  const seeded = await newInvitation()
  await page.goto(seeded.invitation)
  await expect(heading(page, 'Jordan invited you')).toBeVisible()
  await picture(page, 'invitation')

  await openInvitation(page, seeded)
  await expect(heading(page, 'Hi Sam')).toBeVisible()
  await page.getByRole('button', { name: 'Start' }).click()

  await expect(heading(page, QUESTIONS[0]!)).toBeVisible()
  await picture(page, 'first-question')
  await page.getByRole('button', { name: 'They ask at the desk' }).click()
  await page.getByRole('button', { name: 'Next question' }).click()

  await expect(heading(page, QUESTIONS[1]!)).toBeVisible()
  await page.getByRole('textbox', { name: 'Your answer' }).fill('Tools come back late.')
  await page.getByRole('button', { name: 'Save and exit' }).click()
  await expect(heading(page, 'Your answers are saved')).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'Continue' }).click()
  // Both the question and what they had typed are still there.
  await expect(heading(page, QUESTIONS[1]!)).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Your answer' })).toHaveValue('Tools come back late.')

  await page.getByRole('button', { name: 'I’m done with the interview' }).click()
  await page.getByRole('button', { name: 'Yes, I’m done' }).click()
  await page.getByRole('button', { name: 'Check what we wrote' }).click()

  for (let part = 1; part <= 10; part++) {
    await expect(page.getByText(`Checking what we wrote: part ${part} of 10`)).toBeVisible()
    await page.getByRole('button', { name: 'Yes, that’s right' }).click()
  }
  await expect(heading(page, 'You’ve checked all 10 parts')).toBeVisible()
  await picture(page, 'all-parts-checked')
})
