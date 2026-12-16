import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'

// #22 acceptance gaps (docs/acceptance.md, stories 128 and 129) on the
// group page, as the shared owner on Trip to Japan. Read-only: nothing is
// saved, since an over-the-cap payment never sends. Chromium only (the
// config ignores *a11y.spec* elsewhere).
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

test.beforeEach(needsStack)

async function openJapan(page: Page, baseURL: string | undefined) {
  const { owner } = dashboardGuests()
  await signInAs(page.context(), baseURL, owner)
  await page.goto(`/groups/${owner.groups.grp_japan_2024}`)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
  ).toBeVisible()
}

async function expectNoAxeViolations(page: Page, state: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations, state).toEqual([])
}

/** No sideways scroll, nothing past the right edge, no clipped amount. */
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
    const clipped = [...document.querySelectorAll('.tabular-nums')]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => el.textContent)
    return { scroll: root.scrollWidth - root.clientWidth, wide, clipped }
  })
  expect(overflow, state).toEqual({ scroll: 0, wide: [], clipped: [] })
}

// Story 129 (WCAG 1.4.4 + 1.4.10): both sheets, open with their details
// and errors, at 320 CSS px with 200% text.
for (const scheme of ['light', 'dark'] as const) {
  test(`sheets at 320px with 200% text: no sideways scroll, no axe violations (${scheme})`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 })
    await page.emulateMedia({ colorScheme: scheme })
    await openJapan(page, baseURL)
    await page.addStyleTag({ content: 'html { font-size: 200% !important }' })

    // Add expense: the preview, and Details open.
    await page.locator('#add-expense-button-mobile').click()
    await page.getByLabel('Amount').fill('4000')
    await page.locator('summary', { hasText: /^Details:/ }).click()
    await expect(
      page.getByRole('region', { name: 'Split preview' }),
    ).toContainText('$1,000.00')
    await expectNoOverflow(page, 'add expense, details open')
    await expectNoAxeViolations(page, 'add expense, details open')
    await page.keyboard.press('Escape')
    await expect(
      page.getByRole('region', { name: 'Add an expense' }),
    ).toBeHidden()

    // Settle: open from a shortcut, then over the cap for the error.
    await page
      .getByRole('region', { name: 'Member balances' })
      .getByRole('button', { name: / paid you$/ })
      .first()
      .click()
    await page.getByLabel('Amount').fill('999999')
    await page
      .getByRole('button', { name: 'Record payment', exact: true })
      .click()
    await expect(page.getByText(/^At most \$/)).toBeVisible()
    await expectNoOverflow(page, 'settle, with the cap error')
    await expectNoAxeViolations(page, 'settle, with the cap error')
  })
}

/**
 * The visible elements that would move: those with a transform or an
 * animation class whose computed style still carries a transition of a
 * transform property, or a running CSS animation. Read from computed
 * style, not from timing, so it can't miss a short transition.
 */
async function motionSources(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const MOVING = /(^|,\s*)(all|transform|translate|rotate|scale)(\s*,|$)/
    return [
      ...document.querySelectorAll<HTMLElement | SVGElement>(
        '[class*="rotate-"], [class*="scale-"], [class*="translate-"], [class*="animate-"]',
      ),
    ]
      .filter((el) => el.checkVisibility())
      .filter((el) => {
        const style = getComputedStyle(el)
        const moves =
          MOVING.test(style.transitionProperty) &&
          style.transitionDuration.split(',').some((d) => parseFloat(d) > 0)
        return moves || style.animationName !== 'none'
      })
      .map(
        (el) =>
          `${el.tagName}.${String(el.getAttribute('class')).slice(0, 60)}`,
      )
  })
}

// Story 128: with reduced motion, nothing on the group page moves after
// opening a row, the group list and the add-expense sheet. The control
// run without it finds the row chevron, so the check isn't vacuous.
test('reduced motion: the group page starts no motion; without it the chevron turns', async ({
  page,
  baseURL,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'one engine is enough')
  await page.setViewportSize({ width: 375, height: 800 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openJapan(page, baseURL)
  const castle = page.locator('summary', { hasText: 'Osaka Castle entry' })
  await castle.click()
  await expect(page.locator('details', { has: castle })).toHaveAttribute(
    'open',
    '',
  )
  const control = await motionSources(page)
  expect(
    control.some((el) => el.includes('rotate-180')),
    'control',
  ).toBe(true)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.reload()
  await castle.click()
  await expect(page.locator('details', { has: castle })).toHaveAttribute(
    'open',
    '',
  )
  expect(await motionSources(page), 'a row open').toEqual([])
  const list = page.getByRole('button', { name: /Groups:\s*Trip to Japan/ })
  await list.click()
  await expect(list).toHaveAttribute('aria-expanded', 'true')
  expect(await motionSources(page), 'the group list open').toEqual([])
  await list.click()
  await page.locator('#add-expense-button-mobile').click()
  await expect(page.getByLabel('Amount')).toBeFocused()
  expect(await motionSources(page), 'the add-expense sheet open').toEqual([])
})
