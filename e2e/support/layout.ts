import { expect, type Page } from '@playwright/test'

/** No sideways scroll, nothing past the right edge, no clipped amount. */
export async function expectNoOverflow(page: Page, state: string) {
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
