import { render, screen } from '@testing-library/react'
import Privacy from './page'

it('has a single h1', () => {
  render(<Privacy />)
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
})

// The topics the plan (§13) and Google's consent-screen review require.
it.each([
  /what we store/i,
  /guest/i,
  /browser storage/i,
  /google sign-in/i,
  /turnstile/i,
  /deleting your account/i,
  /who processes/i,
  /contact/i,
])('has a section about %s', (name) => {
  render(<Privacy />)
  expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument()
})

it('says closing the browser does not delete guest data', () => {
  render(<Privacy />)
  expect(
    screen.getByText(/closing the browser does not delete/i),
  ).toBeInTheDocument()
})

it("links to Cloudflare's Turnstile privacy addendum", () => {
  render(<Privacy />)
  expect(
    screen.getByRole('link', { name: /turnstile privacy addendum/i }),
  ).toHaveAttribute(
    'href',
    'https://www.cloudflare.com/turnstile-privacy-policy/',
  )
})
