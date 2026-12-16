import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeleteState } from '@/app/settings/delete-account/actions'

// Each submit returns the next scripted state; an Error is thrown, as
// Next does when the response isn't the action's (offline, a 503).
const replies: (DeleteState | Error)[] = []
const deleteAccount = vi.fn(async (_: DeleteState, data: FormData) => {
  void data
  const next = replies.shift() ?? {}
  if (next instanceof Error) throw next
  return next
})
vi.mock('@/app/settings/delete-account/actions', () => ({
  deleteAccount,
  signInAgain: vi.fn(),
}))

const { DeleteAccountForm } = await import('./delete-account-form')

const confirmField = () => screen.getByLabelText('Type DELETE to confirm')
async function submit(name = 'Delete my account') {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
  })
}

beforeEach(() => {
  replies.length = 0
  deleteAccount.mockClear()
})

describe('DeleteAccountForm', () => {
  it('sends the typed word and the account the page showed', async () => {
    render(<DeleteAccountForm user="user-a" plan="p1" />)
    fireEvent.change(confirmField(), { target: { value: 'DELETE' } })
    await submit()
    const data = deleteAccount.mock.calls[0][1]
    expect(data.get('confirm')).toBe('DELETE')
    expect(data.get('user')).toBe('user-a')
    expect(data.get('plan')).toBe('p1')
  })

  it('focuses the field on a confirm refusal, keeping what was typed', async () => {
    replies.push({ field: 'Type DELETE in capitals to confirm.' })
    render(<DeleteAccountForm user="u" plan="p1" />)
    fireEvent.change(confirmField(), { target: { value: 'delete' } })
    await submit()
    expect(confirmField()).toHaveFocus()
    expect(confirmField()).toHaveValue('delete')
    expect(confirmField()).toHaveAccessibleDescription(
      'Type DELETE in capitals to confirm.',
    )
  })

  it('offers a fresh sign-in when the last one is too old', async () => {
    replies.push({ stale: true })
    render(<DeleteAccountForm user="u" plan="p1" />)
    await submit()
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Delete my account' }),
    ).toBeDisabled()
  })

  it('after a partial failure the button retries', async () => {
    replies.push({ partial: true, message: 'Try again.' })
    render(<DeleteAccountForm user="u" plan="p1" />)
    fireEvent.change(confirmField(), { target: { value: 'DELETE' } })
    await submit()
    expect(screen.getByText('Try again.')).toBeVisible()
    await submit('Try again')
    expect(deleteAccount).toHaveBeenCalledTimes(2)
  })

  it('keeps the partial state when the retry cannot reach the server', async () => {
    replies.push({ partial: true, message: 'x' }, new Error('offline'))
    render(<DeleteAccountForm user="u" plan="p1" />)
    await submit()
    await submit('Try again')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
    expect(screen.getByText(/couldn’t confirm whether/)).toBeVisible()
  })

  it('a lost response marks the outcome unknown and keeps it (GPT round 2, #3)', async () => {
    replies.push(new Error('offline'), { field: 'x' })
    render(<DeleteAccountForm user="u" plan="p1" />)
    await submit()
    expect(screen.getByText(/couldn’t confirm whether/)).toBeVisible()
    await submit()
    const second = deleteAccount.mock.calls[1][0]
    expect(second.unknown).toBe(true)
  })

  it('disables the button once the shown account is gone', async () => {
    replies.push({ ended: true, message: 'Reload the page.' })
    render(<DeleteAccountForm user="u" plan="p1" />)
    await submit()
    expect(
      screen.getByRole('button', { name: 'Delete my account' }),
    ).toBeDisabled()
  })

  it('keeps one mounted live region for results', () => {
    const { container } = render(<DeleteAccountForm user="u" plan="p1" />)
    const region = container.querySelector('[aria-live="polite"]')
    expect(region).toHaveAttribute('aria-atomic', 'true')
    expect(region).toHaveClass('empty:sr-only')
  })
})
