import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'

// The dashboard's accessibility, as the guests dashboard.setup.ts made.
// Chromium only (the config ignores *a11y.spec* in the other engines),
// like a11y.spec.ts. Axe catches what it can; the reflow checks below
// cover layout it can't (WCAG 1.4.10, 1.4.4).
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const SCHEMES = ['light', 'dark'] as const

test.beforeEach(needsStack)

async function open(page: Page, baseURL: string | undefined, sample: string) {
  const { owner } = dashboardGuests()
  await signInAs(page.context(), baseURL, owner)
  await page.goto(`/groups/${owner.groups[sample]}`)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Groups' })).toBeAttached()
}

async function expectNoAxeViolations(page: Page, state: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations, state).toEqual([])
}

/** Every expense open, and the mobile group list too. */
async function expandEverything(page: Page) {
  await page.evaluate(() => {
    for (const d of document.querySelectorAll('details')) d.open = true
  })
  const toggle = page.getByRole('button', { name: /Groups:/ })
  if (await toggle.isVisible()) await toggle.click()
}

/** Nothing wider than the viewport: no sideways scroll, nothing cut off. */
async function expectNoOverflow(page: Page, state: string) {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement
    const wide = [...document.querySelectorAll('body *')]
      .filter((el) => el.getBoundingClientRect().right > root.clientWidth + 1)
      .map(
        (el) =>
          el.tagName +
          (el.id ? `#${el.id}` : '') +
          ` "${el.textContent?.slice(0, 20)}"`,
      )
    // An amount must never be clipped inside its own box.
    const clipped = [...document.querySelectorAll('.tabular-nums')]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => el.textContent)
    return { scroll: root.scrollWidth - root.clientWidth, wide, clipped }
  })
  expect(overflow, state).toEqual({ scroll: 0, wide: [], clipped: [] })
}

for (const scheme of SCHEMES) {
  for (const width of [375, 768, 1440]) {
    test(`Trip to Japan: no axe violations, collapsed and expanded (${scheme}, ${width}px)`, async ({
      page,
      baseURL,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme: scheme })
      await open(page, baseURL, 'grp_japan_2024')
      await expectNoAxeViolations(page, 'collapsed')
      await expandEverything(page)
      await expectNoAxeViolations(page, 'expanded')
    })
  }

  // WCAG 1.4.10 reflow at 320 CSS px with 1.4.4's 200% text, on the real
  // data and on the extreme group (longest names, the largest amount).
  for (const sample of ['grp_japan_2024', 'extreme']) {
    test(`${sample}: 320px wide with 200% text, ${scheme}`, async ({
      page,
      baseURL,
    }) => {
      await page.setViewportSize({ width: 320, height: 640 })
      await page.emulateMedia({ colorScheme: scheme })
      await open(page, baseURL, sample)
      await page.addStyleTag({ content: 'html { font-size: 200% !important }' })
      await expandEverything(page)
      await expectNoOverflow(page, `${sample} 320px 200%`)
      await expectNoAxeViolations(page, `${sample} 320px 200%`)
    })
  }

  // The sidebar appears at lg (1024px): the tightest point for content.
  for (const width of [1000, 1024, 1050]) {
    test(`extreme group around the lg breakpoint (${scheme}, ${width}px)`, async ({
      page,
      baseURL,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme: scheme })
      await open(page, baseURL, 'extreme')
      await expandEverything(page)
      await expect(
        page.getByRole('region', { name: 'Your balance' }),
      ).toContainText('$5,000,000,000,000.00')
      await expectNoOverflow(page, `extreme ${width}px`)
      await expectNoAxeViolations(page, `extreme ${width}px`)
    })
  }
}

/**
 * Every visible control smaller than 44 × 44 px (spec 123). Not counted:
 * links inside running text (display: inline, WCAG 2.5.5's inline
 * exception), the chart's marks (one tab stop; their values are also in
 * the breakdown and the activity list), visually hidden inputs whose
 * label is the target, and the skip link until it is focused.
 */
async function smallTargets(page: Page) {
  return page.evaluate(() => {
    const out = new Set<string>()
    const controls = document.querySelectorAll<HTMLElement>(
      'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=radio], [role=checkbox], [role=tab]',
    )
    for (const el of controls) {
      if (el.closest('svg, [inert]')) continue
      if (!el.checkVisibility()) continue
      if (getComputedStyle(el).display === 'inline') continue
      if (el.matches('.sr-only, .sr-only *')) continue
      if (el instanceof HTMLInputElement && el.closest('label')) continue
      const r = el.getBoundingClientRect()
      if (r.width <= 1 || r.height <= 1) continue
      if (r.width < 44 || r.height < 44) {
        const name = (el.getAttribute('aria-label') ?? el.textContent ?? '')
          .trim()
          .slice(0, 40)
        out.add(
          `${el.tagName} "${name}" ${Math.round(r.width)}×${Math.round(r.height)}`,
        )
      }
    }
    return [...out]
  })
}

test('375px: every control is a 44px touch target (spec 123)', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await open(page, baseURL, 'grp_japan_2024')
  await expect(
    page.getByRole('region', { name: 'Member balances' }),
  ).toBeVisible()
  expect(await smallTargets(page), 'the group page').toEqual([])
  // The skip link is left out above while hidden: focused, it's a target.
  const skip = page.getByRole('link', { name: 'Skip to content' })
  await skip.focus()
  await expect(skip).toBeFocused()
  const box = (await skip.boundingBox())!
  expect(box.width, 'skip link width').toBeGreaterThanOrEqual(44)
  expect(box.height, 'skip link height').toBeGreaterThanOrEqual(44)
  await skip.blur()
  await expandEverything(page)
  expect(await smallTargets(page), 'rows and the group list open').toEqual([])
  await page.locator('#add-expense-button-mobile').click()
  await expect(page.getByLabel('Amount', { exact: true })).toBeFocused()
  expect(await smallTargets(page), 'Add expense open').toEqual([])
})
