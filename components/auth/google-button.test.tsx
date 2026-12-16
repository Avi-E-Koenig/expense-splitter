import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { GoogleState } from '@/app/(account)/google-actions'
import { GoogleButton } from './google-button'

const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
  })
}

it('posts its hidden fields to the action', async () => {
  const action = vi.fn<(s: GoogleState, d: FormData) => Promise<GoogleState>>(
    async () => ({}),
  )
  render(
    <GoogleButton
      action={action}
      label="Save with Google"
      fields={{ user: 'guest-1' }}
    />,
  )
  await press('Save with Google')
  expect(action).toHaveBeenCalledTimes(1)
  expect(action.mock.calls[0][1].get('user')).toBe('guest-1')
})

it('announces why a press didn’t leave, in a region that was already there', async () => {
  const action = vi.fn(async () => ({ message: 'Something went wrong.' }))
  const { container } = render(
    <GoogleButton action={action} label="Continue with Google" />,
  )
  const region = container.querySelector('[aria-live="polite"]')
  expect(region).toBeEmptyDOMElement()
  await press('Continue with Google')
  expect(region).toHaveTextContent('Something went wrong.')
  const button = screen.getByRole('button', { name: 'Continue with Google' })
  expect(button).toBeEnabled()
  // Disabled while pending drops focus: it comes back for a retry.
  expect(button).toHaveFocus()
})

it('ends when the page’s account changed', async () => {
  const action = vi.fn(async () => ({ message: 'Reload it.', ended: true }))
  render(<GoogleButton action={action} label="Save with Google" />)
  await press('Save with Google')
  expect(
    screen.getByRole('button', { name: 'Save with Google' }),
  ).toBeDisabled()
  expect(screen.getByText('Reload it.')).toHaveFocus()
})

it('the Google mark is decorative: the name is the label alone', () => {
  render(
    <GoogleButton action={async () => ({})} label="Continue with Google" />,
  )
  expect(
    screen.getByRole('button', { name: 'Continue with Google' }),
  ).toBeInTheDocument()
})
