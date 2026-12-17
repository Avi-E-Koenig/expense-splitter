import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { parseCsvStrict } from './support/csv'
import { dashboardGuests, signInAs } from './support/guest'

// #23: the CSV export of the seeded Trip to Japan (read-only, shared owner
// guest). The file is parsed strictly: BOM, CRLF everywhere, RFC 4180
// quoting, one width. "Opens in Excel/Sheets/LibreOffice" itself is a
// manual check.

test.beforeEach(needsStack)

async function download(page: Page) {
  const link = page
    .getByRole('region', { name: 'Activity' })
    .getByRole('link', { name: /^Download CSV/ })
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    link.click(),
  ])
  const bytes = await readFile((await file.path())!)
  return { name: file.suggestedFilename(), bytes }
}

test('downloads every expense, then only the filtered ones', async ({
  page,
  baseURL,
}) => {
  const { owner } = dashboardGuests()
  await signInAs(page.context(), baseURL, owner)
  const path = `/groups/${owner.groups.grp_japan_2024}`
  await page.goto(path)

  const all = await download(page)
  expect(all.name).toBe('trip-to-japan.csv')
  // UTF-8 BOM, so Excel reads it as UTF-8.
  expect([...all.bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
  const rows = parseCsvStrict(all.bytes.toString('utf8').slice(1))
  expect(rows[0]).toEqual([
    'Date',
    'Description',
    'Amount',
    'Currency',
    'Amount (USD)',
    'Category',
    'Paid by',
    'Split type',
    'Alex Chen',
    'Jordan Park',
    'Sam Rivera',
    'Taylor Kim',
  ])
  expect(rows).toHaveLength(14) // 13 expenses, no settlements
  expect(rows).toContainEqual([
    '2024-03-25',
    'Izakaya dinner in Dotonbori',
    '42600',
    'JPY',
    '285.42', // the group (USD) amount: 42600 × 0.0067
    'Food & Drink',
    'Alex Chen',
    'Shares',
    '14200',
    '14200',
    '7100',
    '7100',
  ])
  // Taylor skipped the castle: an empty cell, not 0.
  expect(rows.find((r) => r[1] === 'Osaka Castle entry')?.[11]).toBe('')

  await page.goto(
    `${path}?category=Food+%26+Drink&from=2024-03-01&to=2024-03-31`,
  )
  const food = await download(page)
  expect(food.name).toBe('trip-to-japan_2024-03-01_2024-03-31_filtered.csv')
  const foodRows = parseCsvStrict(food.bytes.toString('utf8').slice(1))
  expect(foodRows.slice(1).map((r) => r[1])).toEqual([
    'Izakaya dinner in Dotonbori',
    'Osaka street food tour',
    'Fushimi Inari snacks & drinks',
    'Sushi Dai at Tsukiji',
  ])
})

test('a stranger gets a 404, not the file', async ({ page, baseURL }) => {
  const { owner, stranger } = dashboardGuests()
  await signInAs(page.context(), baseURL, stranger)
  const res = await page.request.get(
    `/groups/${owner.groups.grp_japan_2024}/export.csv`,
  )
  expect(res.status()).toBe(404)
  expect(res.headers()['cache-control']).toBe('private, no-store')
})

test('signed out: the same sign-in redirect for a real group and a random id', async ({
  browser,
  baseURL,
}) => {
  const { owner } = dashboardGuests()
  // A fresh context: no session cookies.
  const context = await browser.newContext({ baseURL })
  try {
    const answer = async (groupId: string) => {
      const path = `/groups/${groupId}/export.csv`
      const res = await context.request.get(path, { maxRedirects: 0 })
      const location = new URL(res.headers()['location'] ?? '', baseURL)
      // The only difference allowed: `next` names the path asked for.
      expect(location.searchParams.get('next')).toBe(path)
      location.searchParams.delete('next')
      return {
        status: res.status(),
        location: location.toString(),
        // The body may echo the redirect URL: same allowance for `next`.
        body: (await res.text()).replaceAll(encodeURIComponent(path), '<next>'),
      }
    }
    const real = await answer(owner.groups.grp_japan_2024!)
    const random = await answer(randomUUID())
    expect(real.status).toBeGreaterThanOrEqual(300)
    expect(real.status).toBeLessThan(400)
    expect(real).toEqual(random)
  } finally {
    await context.close()
  }
})
