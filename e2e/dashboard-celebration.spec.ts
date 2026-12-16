import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { seededGuest, signInAs } from './support/guest'
import { motionSources } from './support/motion'

// #22 (docs/acceptance.md, story 108): the "All settled up!" celebration
// with and without reduced motion. Sarah's Birthday is one payment from
// square; each test records it as a fresh guest of its own (one seed
// each), so nothing here touches another spec's groups. Chromium only:
// it writes.

test.beforeEach(needsStack)

const region = (page: Page) =>
  page.getByRole('region', { name: 'Suggested settlements' })

/** Records the one suggestion and waits for the celebration. */
async function settleBirthday(page: Page, baseURL: string | undefined) {
  const guest = await seededGuest()
  await signInAs(page.context(), baseURL, guest)
  await page.goto(`/groups/${guest.groups.grp_birthday}`)
  const record = region(page).getByRole('button', { name: /^Record: / })
  await expect(record).toHaveCount(1)
  await record.click()
  await page
    .getByRole('region', { name: 'Record a payment' })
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
  const sources = await motionSources(page)
  expect(
    sources.some((s) => s.includes('motion-safe:transition')),
    sources.join('\n'),
  ).toBe(true)
})

test('with reduced motion it appears without any motion, and is still announced', async ({
  page,
  baseURL,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await settleBirthday(page, baseURL)
  expect(await motionSources(page)).toEqual([])
})
