/**
 * Moving on starts at the top, with the new heading under the keyboard, so
 * nothing is approved or answered from partway down. Run at two small phones.
 */
import type { Locator, Page } from '@playwright/test'
import { expect, heading, openInvitation, signInAsOwner, test } from './fixtures.js'
import {
  beingChecked,
  changesToCheck,
  forgetSignIns,
  newInvitation,
  readyToInvite,
  readyToSign,
  setTrials,
} from './seed.js'
import { OWNER } from './settings.js'
import { QUESTIONS } from './stand-in.js'

const scrolled = (page: Page) => page.evaluate(() => window.scrollY)
const toBottom = (page: Page) => page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))

/** The new screen starts at its top, and a screen reader starts at its heading. */
async function arrived(page: Page, title: Locator) {
  await expect(title).toBeVisible()
  await expect.poll(() => scrolled(page)).toBe(0)
  await expect(title).toBeFocused()
}

for (const viewport of [
  { width: 320, height: 568 },
  { width: 375, height: 667 },
]) {
  test.describe(`at ${viewport.width} by ${viewport.height}`, () => {
    test.use({ viewport })
    // eslint-disable-next-line no-empty-pattern
    test.beforeEach(({}, info) => test.skip(info.project.name !== 'phone', 'these set their own size'))
    // Other tests expect them off, as they are until the owner switches them on.
    test.afterEach(() => setTrials(false))

    test('each part of a document starts at its top', async ({ page }) => {
      await openInvitation(page, await beingChecked())
      const part = (n: number) => page.getByText(`Checking what we wrote: part ${n} of 10`)
      const next = page.getByRole('button', { name: 'Yes, that’s right' })

      // Part 5 is the long one.
      await expect(part(5)).toBeVisible()
      await next.scrollIntoViewIfNeeded()
      expect(await scrolled(page)).toBeGreaterThan(400)
      await next.click()
      await expect(part(6)).toBeVisible()
      await arrived(page, page.getByRole('heading', { level: 1 }))

      // A correction brings the part back, changed.
      await page.getByRole('button', { name: 'Something’s wrong or missing' }).click()
      await page.getByRole('textbox', { name: 'What’s wrong or missing?' }).fill('Tools also get lent for events.')
      await page.getByRole('button', { name: 'Update this part' }).click()
      await expect(page.getByText('We changed what’s marked below. Is it right now?')).toBeVisible()
      await arrived(page, page.getByRole('heading', { level: 1 }))

      for (let n = 6; n <= 10; n++) {
        await expect(part(n)).toBeVisible()
        await next.click()
      }
      await arrived(page, heading(page, 'You’ve checked all 10 parts'))
    })

    test('a list of changes shows its top once confirmed', async ({ page }) => {
      await openInvitation(page, await changesToCheck())
      const confirm = page.getByRole('button', { name: 'Yes, that’s my list' })
      await confirm.scrollIntoViewIfNeeded()
      await confirm.click()
      await arrived(page, heading(page, 'You’ve confirmed your list'))
    })

    test('each question starts at its heading', async ({ page }) => {
      await openInvitation(page, await newInvitation())
      await page.getByRole('button', { name: 'Start' }).click()
      await arrived(page, heading(page, QUESTIONS[0]!))

      await page.getByRole('button', { name: 'They ask at the desk' }).click()
      await page.getByRole('button', { name: 'Next question' }).click()
      await arrived(page, heading(page, QUESTIONS[1]!))

      // Typing keeps the keyboard and the place.
      const box = page.getByRole('textbox', { name: 'Your answer' })
      await box.evaluate((el) => el.scrollIntoView())
      await box.focus()
      const typingAt = await scrolled(page)
      expect(typingAt).toBeGreaterThan(0)
      await box.pressSequentially('Tools come back late.')
      await expect(box).toBeFocused()
      expect(await scrolled(page)).toBeCloseTo(typingAt, -1)

      await page.getByRole('button', { name: 'Not sure, come back to this' }).click()
      await arrived(page, heading(page, QUESTIONS[2]!))
      await page.getByRole('button', { name: 'I’m done with the interview' }).click()
      await page.getByRole('button', { name: 'Leave it open and finish' }).click()
      await arrived(page, heading(page, 'That’s everything'))
    })

    test('a new page starts at its top, and going back keeps the place', async ({ page }) => {
      await setTrials(true)
      await page.goto('/example')
      const tryIt = page.getByRole('link', { name: 'Try it with your own idea' })
      await tryIt.scrollIntoViewIfNeeded()
      const before = await scrolled(page)
      expect(before).toBeGreaterThan(200)

      await tryIt.click()
      await arrived(page, heading(page, 'Try it with your own idea'))

      await page.goBack()
      await expect(heading(page, 'Rosa’s bakery orders')).toBeVisible()
      // Within 5 px of where they were.
      await expect.poll(() => scrolled(page)).toBeCloseTo(before, -1)
      await expect(heading(page, 'Rosa’s bakery orders')).not.toBeFocused()
    })

    test('a link to another tab opens it at its top', async ({ page }) => {
      const seeded = await readyToInvite()
      await signInAsOwner(page)
      await page.getByRole('link', { name: seeded.name }).click()

      const onward = page.getByRole('link', { name: 'Go to the invitation' })
      await onward.scrollIntoViewIfNeeded()
      const before = await scrolled(page)
      expect(before).toBeGreaterThan(100)
      await onward.click()
      await expect(page).toHaveURL(/tab=setup/)
      await arrived(page, heading(page, seeded.name))

      await page.goBack()
      await expect(onward).toBeVisible()
      await expect.poll(() => scrolled(page)).toBeCloseTo(before, -1)
    })

    test('each step of “The app” starts at its top', async ({ page }) => {
      const seeded = await readyToInvite()
      await signInAsOwner(page)
      await page.getByRole('link', { name: seeded.name }).click()
      await arrived(page, heading(page, seeded.name))

      const change = page.getByRole('button', { name: 'Change what you gave' })
      await change.scrollIntoViewIfNeeded()
      expect(await scrolled(page)).toBeGreaterThan(100)
      await change.click()
      await arrived(page, page.getByRole('heading', { name: 'What is there today?' }))

      const back = page.getByRole('button', { name: 'Back to the summary' })
      await back.scrollIntoViewIfNeeded()
      expect(await scrolled(page)).toBeGreaterThan(100)
      await back.click()
      await arrived(page, page.getByRole('heading', { name: 'What it does today' }))
    })

    test('the next step of a sign-in is read from its heading', async ({ page }) => {
      await forgetSignIns()
      await page.goto('/owner')
      await page.getByLabel('Email').fill(OWNER.email)
      await page.getByLabel('Password').fill(OWNER.password)
      await page.getByRole('button', { name: 'Sign in' }).click()
      await arrived(page, heading(page, 'Enter your six-digit code'))
      await page.getByRole('button', { name: 'Use a backup code' }).click()
      await arrived(page, heading(page, 'Enter a backup code'))
      await expect(page.getByLabel('Code')).toHaveCount(1)
      await page.getByRole('button', { name: 'Use my authenticator app' }).click()
      await arrived(page, heading(page, 'Enter your six-digit code'))
      await expect(page.getByLabel('Code')).toHaveCount(1)

      await page.goto('/owner/set-password')
      // Not the owner's, so nothing is sent, and the page says the same.
      await page.getByLabel('Owner email').fill('someone@example.com')
      await page.getByRole('button', { name: 'Email me a link' }).click()
      await arrived(page, heading(page, 'Check your email'))
    })

    test('asking for a new trial link moves to the form', async ({ page }) => {
      await setTrials(true)
      await page.goto('/try#an-invented-token-that-opens-nothing')
      await page.getByRole('link', { name: 'Ask for a new link' }).click()
      await arrived(page, heading(page, 'Try it with your own idea'))
    })

    test('the owner’s next page starts at its top', async ({ page }) => {
      const seeded = await readyToSign()
      await signInAsOwner(page)
      await page.getByRole('link', { name: seeded.name }).click()
      await arrived(page, heading(page, seeded.name))

      const topic = page.locator('a[href*="topic="]').last()
      await topic.scrollIntoViewIfNeeded()
      await topic.click()
      await expect(page.getByRole('link', { name: `‹ ${seeded.name}` })).toBeVisible()
      await arrived(page, page.getByRole('heading', { level: 1 }))

      await toBottom(page)
      await page.getByRole('link', { name: `‹ ${seeded.name}` }).click()
      await arrived(page, heading(page, seeded.name))
    })
  })
}
