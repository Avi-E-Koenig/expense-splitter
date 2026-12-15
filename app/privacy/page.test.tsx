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
  /your requests/i,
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

const CONTACT = 'privacy@avi-koenig.dev'

it('names the operator and gives a private contact address', () => {
  render(<Privacy />)
  expect(screen.getAllByText(/avi e\. koenig/i).length).toBeGreaterThan(0)
  for (const link of screen.getAllByRole('link', { name: CONTACT }))
    expect(link).toHaveAttribute('href', `mailto:${CONTACT}`)
  expect(screen.queryByRole('link', { name: /github/i })).toBeNull()
})

it('marks account deletion as planned, not live', () => {
  render(<Privacy />)
  const section = screen
    .getByRole('heading', { level: 2, name: /deleting your account/i })
    .closest('section')!
  expect(section).toHaveTextContent(/planned/i)
})

it('warns guests not to enter real financial information', () => {
  render(<Privacy />)
  expect(
    screen.getByText(/don.t enter sensitive or real financial/i),
  ).toBeInTheDocument()
})

it('makes no absolute tracking claim', () => {
  const { container } = render(<Privacy />)
  expect(container).not.toHaveTextContent(/no tracking/i)
  expect(container).not.toHaveTextContent(/only receives what it needs/i)
})
