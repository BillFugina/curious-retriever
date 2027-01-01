import { expect, heading, openInvitation, picture, signInAsOwner, test } from './fixtures.js'
import {
  beingChecked,
  changesToCheck,
  DRAFT,
  newInvitation,
  readyToInvite,
  readyToSign,
  setTrials,
  withDraft,
} from './seed.js'
import { QUESTIONS } from './stand-in.js'

/** The seeded states the two paths don't pass through. */

test('an interview opens with what was typed and not sent', async ({ page }) => {
  await openInvitation(page, await withDraft())
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('textbox', { name: 'Your answer' })).toHaveValue(DRAFT)
  await picture(page, 'question-with-draft')
})

test('of two tabs side by side, the one left behind changes nothing and keeps its words', async ({ page, context }) => {
  await openInvitation(page, await withDraft())
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(heading(page, QUESTIONS[2]!)).toBeVisible()
  const behind = await context.newPage()
  await behind.goto(page.url())
  await expect(heading(behind, QUESTIONS[2]!)).toBeVisible()

  await page.getByRole('button', { name: 'Next question' }).click()
  await expect(heading(page, QUESTIONS[3]!)).toBeVisible()
  await behind.getByRole('textbox', { name: 'Your answer' }).fill('Words from the other tab')
  await behind.getByRole('button', { name: 'Next question' }).click()
  await expect(heading(behind, QUESTIONS[3]!)).toBeVisible()
  await expect(behind.getByRole('alert')).toHaveText(/^This page was out of date/)
  await expect(behind.getByRole('status').filter({ hasText: 'This wasn’t sent.' })).toContainText(
    'Words from the other tab',
  )
  await picture(behind, 'out-of-date')

  // It is up to date now, so it can go on from here.
  await behind.getByRole('textbox', { name: 'Your answer' }).fill('From the second tab')
  await behind.getByRole('button', { name: 'Next question' }).click()
  // The stand-in asks its questions again from the first once it runs out.
  await expect(heading(behind, QUESTIONS[0]!)).toBeVisible()
  await expect(behind.getByRole('alert')).toHaveCount(0)
})

test('a long document being checked opens at the next part, and takes a correction', async ({ page }) => {
  await openInvitation(page, await beingChecked())
  await expect(page.getByText('Checking what we wrote: part 5 of 10')).toBeVisible()
  await expect(heading(page, 'What the app must do')).toBeVisible()
  await picture(page, 'document-review')

  await page.getByRole('button', { name: 'Something’s wrong or missing' }).click()
  await page.getByRole('textbox', { name: 'What’s wrong or missing?' }).fill('Print a label for each tool.')
  await page.getByRole('button', { name: 'Update this part' }).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'Print a label for each tool.' })).toBeVisible()
})

test('a list of changes shows the client’s ranked list and what stays', async ({ page }) => {
  const seeded = await changesToCheck()
  await openInvitation(page, seeded)
  await expect(heading(page, 'Your changes, most important first')).toBeVisible()
  // In the order it was written, which is the client's to change.
  const ranked = page.locator('ol > li')
  await expect(ranked).toContainText([
    'The due date should show on the loan',
    'Send a text the day before a tool is due.',
    'Search should find a tool',
    'Let a member reserve a tool',
  ])
  await expect(page.getByRole('heading', { name: 'Keep as it is' })).toBeVisible()
  await expect(page.getByText('Adding a new tool takes a few taps.')).toBeVisible()
  await picture(page, 'change-list')
  await page.getByRole('button', { name: 'Yes, that’s my list' }).click()
  await expect(heading(page, 'You’ve confirmed your list')).toBeVisible()
})

test('with trials on, both public pages say what a try takes', async ({ page }) => {
  await setTrials(true)
  try {
    await page.goto('/')
    await expect(page.getByText('takes under 10 minutes. You’ll need an email address.')).toBeVisible()
    await picture(page, 'front-page-trials-on')
    await page.getByRole('link', { name: 'Try it with your own idea' }).click()
    await expect(heading(page, 'Try it with your own idea')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Bill Fugina' })).toBeVisible()
    await picture(page, 'try-trials-on')
  } finally {
    // Other tests expect them off.
    await setTrials(false)
  }
})

test('the public pages draw, and the owner’s view of seeded projects', async ({ page }) => {
  // Each by its own title: the error screen and the loading one have headings too.
  for (const [path, title, name] of [
    ['/', 'Get your software idea written down', 'front-page'],
    ['/example', 'Rosa’s bakery orders', 'example'],
    // Trials are off until the owner switches them on.
    ['/try', 'Trials are closed right now', 'try'],
  ] as const) {
    await page.goto(path)
    await expect(heading(page, title)).toBeVisible()
    await picture(page, name)
  }
  const seeded = await withDraft()
  await signInAsOwner(page)
  await page.getByRole('link', { name: seeded.name }).click()
  await expect(heading(page, seeded.name)).toBeVisible()
  await picture(page, 'project-interview-open')
  await page.getByRole('link', { name: 'Setup', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Topics to cover' })).toBeVisible()
  await picture(page, 'project-setup')
  // What a client hasn't sent is theirs.
  await page.getByRole('link', { name: 'Transcript', exact: true }).click()
  await expect(page.getByText('Not answered yet')).toBeVisible()
  await expect(page.getByText(DRAFT)).toHaveCount(0)

  // The other shapes a project can take, each on its own page.
  for (const [make, shows, name] of [
    [beingChecked, 'Your client has checked 4 of 10 parts.', 'owner-document-being-checked'],
    [readyToSign, 'Your client has checked every part.', 'owner-ready-to-sign'],
    [changesToCheck, 'Your client hasn’t confirmed it yet.', 'owner-list-of-changes'],
  ] as const) {
    const other = await make()
    await page.goto(`/projects/${other.id}`)
    await expect(heading(page, other.name)).toBeVisible()
    await expect(page.getByText(shows)).toBeVisible()
    await picture(page, name)
  }
})

test('each project’s card says where it stands and what waits for the owner', async ({ page }) => {
  const cards = [
    [await readyToInvite(), ['Not invited yet']],
    [await newInvitation(), ['Invited, not opened']],
    [await withDraft(), ['Interviewing', 'Last answered', 'of 12 topics covered']],
    [await beingChecked(), ['Checking the document', 'Last here', '4 of 10 parts checked']],
    [await readyToSign(), ['Ready to sign off', '10 of 10 parts checked']],
    [await changesToCheck(), ['Checking the list', 'List not confirmed yet']],
  ] as const
  await signInAsOwner(page)
  for (const [seeded, words] of cards) {
    const card = page.getByRole('link', { name: seeded.name })
    for (const some of words) await expect(card).toContainText(some)
  }
  await expect(page.getByRole('heading', { name: 'Public trial is off' })).toBeVisible()
  await picture(page, 'project-cards')
  // Nothing runs off the side, on the narrowest phone either.
  if (test.info().project.name === 'phone') await page.setViewportSize({ width: 320, height: 640 })
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
  expect(await fits()).toBe(true)
  await picture(page, 'project-cards-narrow')
})
