/** What the owner's project pages have to do on the narrowest phone. */
import type { Locator, Page } from '@playwright/test'
import { expect, heading, picture, signInAsOwner, test } from './fixtures.js'
import { APP_FILE, changesToCheck, longSummary } from './seed.js'

test.describe('at 320 by 568', () => {
  test.use({ viewport: { width: 320, height: 568 } })
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'phone', 'these set their own size'))

  /** Where the words themselves are, which can run past the box they are in. */
  const words = (links: Locator) =>
    links.evaluateAll((all) =>
      all.map((link) => {
        const range = document.createRange()
        range.selectNodeContents(link)
        const { left, right, top } = range.getBoundingClientRect()
        return { left, right, top, height: link.getBoundingClientRect().height }
      }),
    )

  const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

  test('the four project tabs keep apart, whichever is open', async ({ page }) => {
    const seeded = await changesToCheck()
    await signInAsOwner(page)
    await page.getByRole('link', { name: seeded.name }).click()
    await expect(heading(page, seeded.name)).toBeVisible()
    const tabs = page.getByRole('navigation', { name: 'Project' }).getByRole('link')
    await expect(tabs).toHaveText(['The app', 'Interview', 'Transcript', 'Setup'])

    for (const name of ['Interview', 'Transcript', 'Setup', 'The app']) {
      const tab = tabs.filter({ hasText: name })
      await tab.click()
      await expect(tab).toHaveAttribute('aria-current', 'page')
      const placed = await words(tabs)
      expect(placed[0]!.left).toBeGreaterThanOrEqual(20)
      expect(placed.at(-1)!.right).toBeLessThanOrEqual(300)
      for (const [i, { left, top, height }] of placed.entries()) {
        expect(height).toBeGreaterThanOrEqual(44)
        expect(top, 'all on one line').toBe(placed[0]!.top)
        if (i) expect(left - placed[i - 1]!.right, `room before tab ${i + 1}`).toBeGreaterThanOrEqual(12)
      }
      expect(await sideways(page)).toBe(0)
    }
    await picture(page, 'narrow-tabs')
  })

  test('a long app summary links to its parts, and shows file names when asked', async ({ page }) => {
    const seeded = await longSummary()
    await signInAsOwner(page)
    await page.getByRole('link', { name: seeded.name }).click()
    const parts = page.getByRole('navigation', { name: 'Parts of this summary' })
    await expect(parts).toMatchAriaSnapshot(`
      - navigation "Parts of this summary":
        - list:
          - listitem:
            - link "What people can do 20 lines"
          - listitem:
            - link "What it keeps track of 11 lines"
          - listitem:
            - link "What it connects to 6 lines"
          - listitem:
            - link "These don’t match 1 to answer"
    `)
    await expect(page.getByText(APP_FILE)).toHaveCount(0)
    expect(await sideways(page)).toBe(0)
    await picture(page, 'narrow-summary')
    const short = await page.evaluate(() => document.body.scrollHeight)

    // By keyboard alone: into a part, then on to its first line.
    await parts.getByRole('link', { name: 'What it connects to' }).focus()
    await page.keyboard.press('Enter')
    const part = page.getByRole('heading', { name: 'What it connects to' })
    await expect(part).toBeFocused()
    await expect(part).toBeInViewport()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: /^Line 1: how the desk/ }).last()).toBeFocused()

    // Back is where the links are, and not another page.
    await page.goBack()
    await expect(parts.getByRole('link', { name: 'What it connects to' })).toBeInViewport()
    await parts.getByRole('link', { name: 'These don’t match' }).click()
    await expect(page.getByRole('heading', { name: 'These don’t match' })).toBeInViewport()
    await expect(page.getByRole('heading', { name: 'These don’t match' })).toBeFocused()

    // A line says where it came from while it is being changed.
    const line = page.getByRole('button', { name: /^Line 2: how the desk/ }).first()
    await line.click()
    await expect(page.getByRole('textbox', { name: 'Change this line' })).toHaveAccessibleDescription(
      `From ${APP_FILE}`,
    )
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByText(APP_FILE)).toHaveCount(0)

    // And all of them do, on request. The button keeps the keyboard.
    await page.getByRole('button', { name: 'Show where each line came from' }).focus()
    await page.keyboard.press('Enter')
    const hide = page.getByRole('button', { name: 'Hide where each line came from' })
    await expect(hide).toBeFocused()
    await expect(hide).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByText(`From ${APP_FILE}`)).toHaveCount(37)
    expect(await sideways(page)).toBe(0)
    expect(await page.evaluate(() => document.body.scrollHeight)).toBeGreaterThan(short + 37 * 20 - 1)
    await picture(page, 'narrow-summary-sources')
    await page.keyboard.press('Space')
    await expect(page.getByText(APP_FILE)).toHaveCount(0)
  })
})
