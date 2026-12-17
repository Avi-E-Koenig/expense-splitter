import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { seededGuest, signInAs } from './support/guest'
import { motionSources } from './support/motion'
import { expectNoAxeViolations } from './support/axe'

// #22 (docs/acceptance.md, story 108): the "All settled up!" celebration
// with and without reduced motion. Sarah's Birthday is one payment from
// square; each test records it as a fresh guest of its own (one seed
// each), so nothing here touches another spec's groups. Chromium only:
// it writes.

test.beforeEach(needsStack)

const region = (page: Page) =>
  page.getByRole('region', { name: 'Suggested settlements' })

/**
 * The celebration box's own transition: the properties that have a
 * nonzero duration (the box is the parent of its "All settled up!" line).
 * Scoped to it, so another element's motion (the charts) can't stand in.
 */
async function celebrationTransition(page: Page): Promise<string[]> {
  return region(page)
    .getByText('All settled up!', { exact: true })
    .evaluate((line) => {
      const style = getComputedStyle(line.parentElement!)
      const durations = style.transitionDuration.split(',')
      return style.transitionProperty
        .split(',')
        .map((p) => p.trim())
        .filter(
          (p, i) =>
            p !== 'none' && parseFloat(durations[i % durations.length]) > 0,
        )
    })
}

/** Records the one suggestion and waits for the celebration. */
async function settleBirthday(page: Page, baseURL: string | undefined) {
  const guest = await seededGuest()
  await signInAs(page.context(), baseURL, guest)
  await page.goto(`/groups/${guest.groups.grp_birthday}`)
  const record = region(page).getByRole('button', { name: /^Record: / })
  await expect(record).toHaveCount(1)
  await record.click()
  await page
    .getByRole('dialog', { name: 'Record a payment' })
    .getByRole('button', { name: 'Record payment', exact: true })
    .click()
  await expect(
    region(page).getByText('All settled up!', { exact: true }),
  ).toBeVisible()
  // Said in words either way.
  await expect(
    page.locator('[aria-live="polite"]', {
      hasText: 'All settled up! Nobody owes anyone in this group.',
    }),
  ).toHaveCount(1)
}

test('without reduced motion the celebration pops in (control)', async ({
  page,
  baseURL,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await settleBirthday(page, baseURL)
  const moving = await celebrationTransition(page)
  expect(moving, 'the celebration box transitions').not.toEqual([])
  expect(moving.join(',')).toMatch(/all|opacity|scale|transform/)
})

test('with reduced motion it appears without any motion, and is still announced', async ({
  page,
  baseURL,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await settleBirthday(page, baseURL)
  // The box itself, and then nothing anywhere on the page.
  expect(await celebrationTransition(page)).toEqual([])
  expect(await motionSources(page)).toEqual([])
  // The settled state (#22: axe on every state).
  await expectNoAxeViolations(page)
})
