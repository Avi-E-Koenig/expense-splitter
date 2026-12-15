import { render, screen } from '@testing-library/react'
import { HeroActions } from './hero-actions'

const links = () =>
  screen.queryAllByRole('link').map((a) => a.getAttribute('href'))

it('both live: Try as guest, Sign up and Sign in are links', () => {
  render(<HeroActions guestLive signUpLive />)
  expect(screen.getByRole('link', { name: 'Try as guest' })).toHaveAttribute(
    'href',
    '/guest',
  )
  expect(screen.getByRole('link', { name: 'Sign up' })).toHaveAttribute(
    'href',
    '/sign-up',
  )
  expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
    'href',
    '/sign-in',
  )
  expect(screen.queryByText(/opening soon/i)).toBeNull()
})

it('both off: no links at all, one plain "opening soon" line', () => {
  render(<HeroActions guestLive={false} signUpLive={false} />)
  expect(links()).toEqual([])
  expect(
    screen.getByText('Guest demo and sign-up opening soon'),
  ).toBeInTheDocument()
})

it('guest only: the demo link, no sign-up or sign-in', () => {
  render(<HeroActions guestLive signUpLive={false} />)
  expect(links()).toEqual(['/guest'])
  expect(screen.getByText('Sign-up opening soon')).toBeInTheDocument()
})

it('sign-up only: sign-up and sign-in links, no demo link', () => {
  render(<HeroActions guestLive={false} signUpLive />)
  expect(links()).toEqual(['/sign-up', '/sign-in'])
  expect(screen.getByText('Guest demo opening soon')).toBeInTheDocument()
})
