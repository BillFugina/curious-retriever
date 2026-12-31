/**
 * Moving on starts at the top, with the new heading under the keyboard, so
 * nothing is approved or answered from partway down. Run at two small phones.
 */
import type { Locator, Page } from '@playwright/test'
import { expect, heading, openInvitation, signInAsOwner, test } from './fixtures.js'
import { beingChecked, changesToCheck, newInvitation, readyToSign, setTrials } from './seed.js'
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
      await box.fill('Tools come back late.')
      await box.press('End')
      await box.press('Enter')
      await expect(box).toBeFocused()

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
      await expect.poll(() => scrolled(page)).toBeGreaterThan(200)
      await expect(heading(page, 'Rosa’s bakery orders')).not.toBeFocused()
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
