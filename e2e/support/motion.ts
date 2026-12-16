import type { Page } from '@playwright/test'

/**
 * Every visible element (and its ::before/::after) whose computed style
 * carries a transition with a duration or a CSS animation, whatever the
 * property: read from computed style, not from timing, so a short
 * transition can't slip past. Colour fades count too; under reduced motion
 * nothing on the page may have any.
 */
export async function motionSources(page: Page): Promise<string[]> {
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
