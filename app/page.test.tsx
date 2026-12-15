import { render, screen, within } from '@testing-library/react'
import Home from './page'

it('has one h1 and an h2 per section', () => {
  render(<Home />)
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  expect(
    screen.getByRole('heading', { level: 2, name: /why expense splitter/i }),
  ).toBeInTheDocument()
})

it('offers both entry points from the hero', () => {
  render(<Home />)
  const hero = screen.getByRole('region', { name: /split expenses/i })
  expect(
    within(hero).getByRole('link', { name: 'Try as guest' }),
  ).toHaveAttribute('href', '/guest')
  expect(within(hero).getByRole('link', { name: 'Sign up' })).toHaveAttribute(
    'href',
    '/sign-up',
  )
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
