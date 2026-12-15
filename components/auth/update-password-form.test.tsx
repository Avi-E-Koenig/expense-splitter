import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FormState } from '@/app/(account)/actions'

// Each submit returns the next scripted state.
// A reply that is an Error is thrown, as Next does when the action's
// response isn't one (e.g. the proxy's 503 page).
const replies: (FormState | Error)[] = []
vi.mock('@/app/(account)/actions', () => ({
  updatePassword: vi.fn(async () => {
    const next = replies.shift() ?? { email: '' }
    if (next instanceof Error) throw next
    return next
  }),
}))

const { UpdatePasswordForm } = await import('./update-password-form')

const CODE_SENT: FormState = { email: '', reauth: true, codeSent: true }
const WRONG_CODE: FormState = {
  email: '',
  reauth: true,
  fields: { code: 'That code is wrong or has expired.' },
}

async function save() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save password' }))
  })
}
const resend = () => screen.getByRole('button', { name: 'Send a new code' })

describe('UpdatePasswordForm: a failed request', () => {
  beforeEach(() => {
    replies.length = 0
  })

  it('keeps the code step and the passwords, and says to try again', async () => {
    render(<UpdatePasswordForm user="u" session="s" />)
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'a-new-password-1' },
    })
    replies.push(
      { ...CODE_SENT },
      new Error('An unexpected response was received from the server.'),
    )
    await save()
    expect(screen.getByLabelText('Code from the email')).toBeInTheDocument()
    await save()
    expect(screen.getByLabelText('Code from the email')).toBeInTheDocument()
    expect(screen.getByLabelText('New password')).toHaveValue(
      'a-new-password-1',
    )
    expect(screen.getByText(/couldn’t reach the server/i)).toBeInTheDocument()
  })
})

describe('UpdatePasswordForm: the resend wait', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    replies.length = 0
  })
  afterEach(() => vi.useRealTimers())

  it('counts a minute from the last code email, not from later failures', async () => {
    render(<UpdatePasswordForm user="u" session="s" />)
    replies.push(CODE_SENT, WRONG_CODE)
    await save()
    expect(resend()).toBeDisabled()

    await act(async () => vi.advanceTimersByTime(30_000))
    await save() // a wrong code, 30 s in: no new email
    expect(resend()).toBeDisabled()

    await act(async () => vi.advanceTimersByTime(30_001))
    expect(resend()).toBeEnabled()
  })

  it('a new code email starts the wait again', async () => {
    render(<UpdatePasswordForm user="u" session="s" />)
    replies.push({ ...CODE_SENT }, { ...CODE_SENT })
    await save()
    await act(async () => vi.advanceTimersByTime(60_001))
    expect(resend()).toBeEnabled()
    await act(async () => {
      fireEvent.click(resend())
    })
    expect(resend()).toBeDisabled()
    await act(async () => vi.advanceTimersByTime(59_000))
    expect(resend()).toBeDisabled()
    await act(async () => vi.advanceTimersByTime(1_001))
    expect(resend()).toBeEnabled()
  })
})
