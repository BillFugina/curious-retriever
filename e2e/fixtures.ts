import { expect, test as base, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { OWNER_SECRET_FILE } from './global-setup.js'
import { forgetSignIns, oneTimeCode, type Seeded } from './seed.js'
import { OWNER } from './settings.js'

export const test = base.extend<{
  /** What went wrong in the page's own code. Every test ends by expecting none, and no error screen. */
  pageErrors: string[]
}>({
  pageErrors: [
    async ({ page }, provide) => {
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await provide(errors)
      expect(errors, 'errors thrown in the page').toEqual([])
      // What the boundary catches never reaches the page as an error.
      await expect(page.getByRole('heading', { name: 'Something went wrong' })).toHaveCount(0)
    },
    { auto: true },
  ],
})

export { expect }

/** The owner's password and code, typed into the sign-in screens. */
export async function signInAsOwner(page: Page) {
  await forgetSignIns()
  await page.goto('/owner')
  await page.getByLabel('Email').fill(OWNER.email)
  await page.getByLabel('Password').fill(OWNER.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByLabel('Code').fill(oneTimeCode(await readFile(OWNER_SECRET_FILE, 'utf8')))
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('heading', { name: 'Your projects' })).toBeVisible()
}

/** The invitation link and its one button, which signs the client in. */
export async function openInvitation(page: Page, { invitation, id }: Seeded) {
  await forgetSignIns()
  await page.goto(invitation)
  await page.getByRole('button', { name: 'Open my interview' }).click()
  await page.waitForURL(`**/interview/${id}`)
}

/** A picture of the whole page, kept with the run for a person to look at. */
export async function picture(page: Page, name: string) {
  await page.screenshot({ path: `screenshots/${test.info().project.name}/${name}.png`, fullPage: true })
}

export const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { level: 1, name })
