import { render, screen, within } from '@testing-library/react'
import { GUEST_DEMO_LIVE, SIGN_UP_LIVE } from '@/lib/features'
import Home from './page'

it('has one h1 and an h2 per section', () => {
  render(<Home />)
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  expect(
    screen.getByRole('heading', { level: 2, name: /why expense splitter/i }),
  ).toBeInTheDocument()
})

// The CTAs themselves are covered flag by flag in hero-actions.test.tsx.
// Here: the page honours the real flags, so prod never links a missing route.
it('links to a gated route only when its flag is on', () => {
  render(<Home />)
  const hrefs = screen.getAllByRole('link').map((a) => a.getAttribute('href'))
  expect(hrefs.includes('/guest')).toBe(GUEST_DEMO_LIVE)
  expect(hrefs.includes('/sign-up')).toBe(SIGN_UP_LIVE)
  expect(hrefs.includes('/sign-in')).toBe(SIGN_UP_LIVE)
})

it('lists four feature highlights', () => {
  render(<Home />)
  const features = screen.getByRole('list', { name: /features/i })
  expect(within(features).getAllByRole('listitem')).toHaveLength(4)
})

it('links to the privacy page', () => {
  render(<Home />)
  const links = screen.getAllByRole('link', { name: /privacy/i })
  expect(links.length).toBeGreaterThan(0)
  for (const link of links) expect(link).toHaveAttribute('href', '/privacy')
})

it('keeps the decorative product shot out of the accessibility tree', () => {
  const { container } = render(<Home />)
  const shot = container.querySelector('[data-product-shot]')
  expect(shot).toHaveAttribute('aria-hidden', 'true')
})

// Review (#46): claims must match shipped behaviour. The settle-up
// algorithm is greedy (fewer payments, not the fewest), currencies are a
// supported list, and guest conversion and account deletion aren't live.
it.each([
  /fewest/i,
  /shortest/i,
  /any currency/i,
  /every currency/i,
  /to the cent/i,
  /comes with you/i,
  /delete your account/i,
  /no tracking/i,
])('makes no claim matching %s', (claim) => {
  const { container } = render(<Home />)
  expect(container).not.toHaveTextContent(claim)
})

it('labels the product shot as an illustrative preview', () => {
  render(<Home />)
  expect(screen.getByText('Illustrative preview')).toBeVisible()
})

it('shares the hero headline and subhead as its link preview, with a canonical URL', async () => {
  const { metadata } = await import('./page')
  const { HERO_TITLE, HERO_SUBHEAD } = await import('./_landing/copy')
  render(<Home />)
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
    HERO_TITLE,
  )
  expect(screen.getByText(HERO_SUBHEAD)).toBeInTheDocument()
  expect(metadata.openGraph).toMatchObject({
    title: HERO_TITLE,
    description: HERO_SUBHEAD,
    url: '/',
    siteName: 'Expense Splitter',
  })
  expect(metadata.twitter).toMatchObject({
    card: 'summary_large_image',
    title: HERO_TITLE,
    description: HERO_SUBHEAD,
  })
  expect(metadata.alternates).toEqual({ canonical: '/' })
})
