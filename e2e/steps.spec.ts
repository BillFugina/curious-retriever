/**
 * Each step has its own address: Back goes to the step before, at the same
 * place, and a reload stays on the step with what was typed. Run at two small
 * phones.
 */
import type { Page } from '@playwright/test'
import { expect, heading, signInAsOwner, test } from './fixtures.js'
import { longSummary, readyToInvite, readyToSign } from './seed.js'

const scrolled = (page: Page) => page.evaluate(() => window.scrollY)

for (const viewport of [
  { width: 320, height: 568 },
  { width: 375, height: 667 },
]) {
  test.describe(`at ${viewport.width} by ${viewport.height}`, () => {
    test.use({ viewport })
    // eslint-disable-next-line no-empty-pattern
    test.beforeEach(({}, info) => test.skip(info.project.name !== 'phone', 'these set their own size'))

    test('the example keeps the tab they were reading', async ({ page }) => {
      await page.goto('/example')
      const tab = (name: string) => page.getByRole('button', { name })
      await tab('The document').click()
      await expect(tab('The document')).toHaveAttribute('aria-pressed', 'true')
      await page.reload()
      await expect(tab('The document')).toHaveAttribute('aria-pressed', 'true')

      const last = page.getByRole('heading', { level: 2 }).last()
      await last.scrollIntoViewIfNeeded()
      const before = await scrolled(page)
      expect(before).toBeGreaterThan(400)
      // To another page and back. The header's link is out of sight down here.
      await page.evaluate(() => (document.querySelector('header a') as HTMLElement).click())
      await expect(heading(page, 'Get your software idea written down')).toBeVisible()
      await page.goBack()
      await expect(tab('The document')).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(() => scrolled(page)).toBeCloseTo(before, -1)

      await page.goBack()
      await expect(tab('The interview')).toHaveAttribute('aria-pressed', 'true')
      await expect(heading(page, 'Rosa’s bakery orders')).toBeVisible()
    })

    test('changing what was given about an app is a step of its own, and keeps what is typed', async ({ page }) => {
      const seeded = await readyToInvite()
      await signInAsOwner(page)
      await page.getByRole('link', { name: seeded.name }).click()
      const form = page.getByRole('heading', { name: 'What is there today?' })
      const summary = page.getByRole('heading', { name: 'What it does today' })
      const pasted = page.getByRole('textbox', { name: 'Paste text' })
      const change = page.getByRole('button', { name: 'Change what you gave' })

      await change.scrollIntoViewIfNeeded()
      const before = await scrolled(page)
      expect(before).toBeGreaterThan(100)
      await change.click()
      await expect(form).toBeFocused()
      await pasted.fill('Volunteers lend tools, and now they also repair them.')
      await page.reload()
      await expect(form).toBeVisible()
      await expect(pasted).toHaveValue('Volunteers lend tools, and now they also repair them.')

      await page.goBack()
      await expect(summary).toBeVisible()
      await expect.poll(() => scrolled(page)).toBeCloseTo(before, -1)
      await expect(summary).not.toBeFocused()

      // Nothing was sent, and nothing is lost.
      await change.click()
      await expect(pasted).toHaveValue('Volunteers lend tools, and now they also repair them.')
      await page.getByRole('button', { name: 'Read these' }).click()
      await expect(summary).toBeVisible()
      await expect(page).toHaveURL(/\?tab=app$/)
      await page.reload()
      await expect(summary).toBeVisible()
    })

    test('a line of the summary being changed is still there after a reload', async ({ page }) => {
      const seeded = await longSummary()
      await signInAsOwner(page)
      await page.getByRole('link', { name: seeded.name }).click()
      const box = page.getByRole('textbox', { name: 'Change this line' })
      await page
        .getByRole('button', { name: /^Line 3: how the desk/ })
        .first()
        .click()
      await expect(box).toBeFocused()
      await box.fill('Members can lend a tool to each other.')
      await page.reload()
      await expect(box).toHaveValue('Members can lend a tool to each other.')
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(page.getByRole('button', { name: /^Members can lend a tool to each other/ })).toBeVisible()

      // Sent, so there is nothing left to bring back.
      await page.reload()
      await expect(page.getByRole('button', { name: /^Members can lend a tool to each other/ })).toBeVisible()
      await expect(box).toHaveCount(0)
    })
  })
}

test('on a laptop, going back to a picked topic keeps the place', async ({ page }, info) => {
  test.skip(info.project.name !== 'laptop', 'a phone gives a topic its own screen')
  // Short, so that the topic’s details start out of sight.
  await page.setViewportSize({ width: 1280, height: 500 })
  const seeded = await readyToSign()
  await signInAsOwner(page)
  await page.getByRole('link', { name: seeded.name }).click()
  await page.locator('a[href*="topic="]').last().click()
  await expect(page).toHaveURL(/topic=/)
  // Brought into view when it is picked.
  await expect.poll(() => scrolled(page)).toBeGreaterThan(100)

  await page.evaluate(() => window.scrollTo(0, 0))
  await page.evaluate(() => (document.querySelector('a[href$="/ask"]') as HTMLElement).click())
  await expect(heading(page, 'Ask Sam something')).toBeVisible()
  await page.goBack()
  await expect(heading(page, seeded.name)).toBeVisible()
  await expect(page).toHaveURL(/topic=/)
  // Long enough for a late move to show.
  await page.waitForTimeout(500)
  expect(await scrolled(page)).toBe(0)
})
