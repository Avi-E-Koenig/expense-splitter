import { act, fireEvent, render, screen } from '@testing-library/react'
import { type Ref, useEffect, useImperativeHandle } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FormState } from '@/app/(account)/actions'
import type { TurnstileHandle } from '@/components/turnstile'
import { useCaptchaAction } from './use-captcha-action'

// A stand-in widget: hands out a token on mount, and on reset() reports
// null (as the real one does) until the test issues a new token.
const reset = vi.fn()
let issue: (token: string | null) => void
vi.mock('@/components/turnstile', () => ({
  Turnstile: ({
    onToken,
    ref,
  }: {
    onToken: (t: string | null) => void
    ref?: Ref<TurnstileHandle>
  }) => {
    issue = onToken
    useImperativeHandle(ref, () => ({
      reset() {
        reset()
        onToken(null)
      },
    }))
    useEffect(() => onToken('token-1'), [onToken])
    return null
  },
}))
vi.mock('@/app/(account)/actions', () => ({}))

function Form({
  action,
}: {
  action: (s: FormState, d: FormData) => Promise<FormState>
}) {
  const { formAction, ready, pending, state, captcha } = useCaptchaAction(
    action,
    'test',
  )
  return (
    <form action={formAction}>
      {captcha}
      <p>{state.message ?? ''}</p>
      <button type="submit" disabled={!ready}>
        {pending ? 'Pending' : 'Send'}
      </button>
    </form>
  )
}

beforeEach(() => reset.mockClear())

describe('useCaptchaAction', () => {
  it('sends the token, disables while pending and resets the widget after a failure', async () => {
    let finish!: (s: FormState) => void
    const action = vi.fn(
      (_: FormState, data: FormData) =>
        new Promise<FormState>((r) => {
          expect(data.get('captcha_token')).toBe('token-1')
          finish = r
        }),
    )
    render(<Form action={action} />)
    const button = await screen.findByRole('button', { name: 'Send' })
    expect(button).toBeEnabled()

    fireEvent.click(button)
    expect(
      await screen.findByRole('button', { name: 'Pending' }),
    ).toBeDisabled()
    await act(async () => finish({ email: '', message: 'Nope' }))

    await screen.findByText('Nope')
    expect(reset).toHaveBeenCalledTimes(1)
    // The spent token is gone: no submit until the widget issues another.
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    act(() => issue('token-2'))
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
  })

  it('resets the widget after a success too (a token is single-use)', async () => {
    const action = vi.fn(async () => ({ email: '', sent: true }))
    render(<Form action={action} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Send' }))
    await vi.waitFor(() => expect(reset).toHaveBeenCalledTimes(1))
    expect(action).toHaveBeenCalledTimes(1)
  })
})
