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
 * Every visible element (and its ::before/::after) whose computed style
 * carries a transition with a duration or a CSS animation, whatever the
 * property: read from computed style, not from timing, so a short
 * transition can't slip past. Colour fades count too; under reduced motion
 * nothing on the page may have any.
 */
async function motionSources(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const timed = (durations: string) =>
      durations.split(',').some((d) => parseFloat(d) > 0)
    // The transitioned properties that have a duration ('none' has none,
    // whatever transition-duration says). Durations repeat to match.
    const transitioned = (style: CSSStyleDeclaration) => {
      const durations = style.transitionDuration.split(',')
      return style.transitionProperty
        .split(',')
        .map((p) => p.trim())
        .filter(
          (p, i) =>
            p !== 'none' && parseFloat(durations[i % durations.length]) > 0,
        )
    }
    const found: string[] = []
    for (const el of document.querySelectorAll('body *')) {
      if (!el.checkVisibility()) continue
      for (const pseudo of [null, '::before', '::after']) {
        const style = getComputedStyle(el, pseudo)
        if (pseudo && style.content === 'none') continue
        const what = [
          transitioned(style).length > 0 &&
            `transition ${transitioned(style).join(', ')}`,
          style.animationName !== 'none' &&
            timed(style.animationDuration) &&
            `animation ${style.animationName}`,
        ].filter(Boolean)
        if (what.length) {
          found.push(
            `${what.join(', ')} on ${el.tagName}${pseudo ?? ''}.${el.getAttribute('class') ?? ''}`,
          )
        }
      }
    }
    return found
  })
}

// Story 128: with reduced motion, no visible element on the group page has
// a transition or an animation, after opening a row, the group list and
// the add-expense sheet. Two controls without it keep the check honest:
// it finds the row chevron's turn, and an injected opacity fade.
test('reduced motion: nothing on the group page transitions or animates; the controls do', async ({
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
    'control: the row chevron turns',
  ).toBe(true)
  // A second control, not a transform: the detector sees an opacity fade.
  await page.evaluate(() => {
    const el = document.createElement('div')
    el.id = 'motion-probe'
    el.textContent = 'probe'
    el.style.transition = 'opacity 200ms'
    document.body.append(el)
  })
  expect(await motionSources(page), 'control: an opacity fade').toContainEqual(
    expect.stringMatching(/^transition opacity on DIV/),
  )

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
