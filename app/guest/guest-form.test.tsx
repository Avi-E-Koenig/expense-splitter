import { act, fireEvent, render, screen } from '@testing-library/react'
import { type Ref, useImperativeHandle } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TurnstileHandle } from '@/components/turnstile'
import { GuestForm } from './guest-form'
import { GUEST_ERRORS, NOBODY } from './state'

// A stand-in widget: the test issues tokens; reset() reports null, as the
// real one does, until the test issues another.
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
    return null
  },
}))
const signIn = vi.fn()
vi.mock('./browser-sign-in', () => ({
  signInGuestInBrowser: (token: string) => signIn(token),
}))
const start = vi.fn()
vi.mock('./actions', () => ({
  startGuestDemo: (prev: unknown, data: FormData) => start(prev, data),
}))

const SEEN = { user: NOBODY, session: NOBODY }
const TOKENS = { accessToken: 'access', refreshToken: 'refresh' }

beforeEach(() => {
  reset.mockClear()
  signIn.mockReset()
  start.mockReset()
})

describe('GuestForm autoStart', () => {
  it('starts by itself on the first token: one sign-in with it, one handoff', async () => {
    signIn.mockResolvedValue(TOKENS)
    // Held open, like a success (it redirects). Settled at the end: React
    // entangles pending async actions, so an open one would hold the next
    // test's transitions too.
    let settle!: (s: { error: null }) => void
    start.mockReturnValue(new Promise((r) => (settle = r)))
    render(
      <GuestForm mode="start" label="Start the demo" seen={SEEN} autoStart />,
    )
    expect(
      screen.getByRole('button', { name: 'Start the demo' }),
    ).toBeDisabled()
    expect(signIn).not.toHaveBeenCalled()

    await act(async () => issue('token-1'))

    expect(signIn).toHaveBeenCalledExactlyOnceWith('token-1')
    expect(start).toHaveBeenCalledTimes(1)
    const data: FormData = start.mock.calls[0][1]
    expect(data.get('mode')).toBe('start')
    expect(data.get('access_token')).toBe('access')
    expect(data.get('refresh_token')).toBe('refresh')
    // The CAPTCHA token goes to Auth only, never to our server.
    expect(data.has('captcha_token')).toBe(false)
    expect(screen.getByRole('button', { name: 'Starting…' })).toBeDisabled()
    await act(async () => settle({ error: null }))
  })

  it('after a failure, a new token waits for the button; the refusal takes focus', async () => {
    signIn.mockResolvedValueOnce({ error: 'captcha' })
    render(
      <GuestForm mode="start" label="Start the demo" seen={SEEN} autoStart />,
    )

    await act(async () => issue('token-1'))
    const message = await screen.findByText(GUEST_ERRORS.captcha)
    expect(message).toHaveFocus()
    expect(reset).toHaveBeenCalledTimes(1)
    expect(start).not.toHaveBeenCalled()

    // The widget's next token: no second automatic attempt.
    await act(async () => issue('token-2'))
    expect(signIn).toHaveBeenCalledTimes(1)
    const button = screen.getByRole('button', { name: 'Start the demo' })
    expect(button).toBeEnabled()

    // The retry is the button, with the new token.
    signIn.mockResolvedValueOnce(TOKENS)
    start.mockResolvedValueOnce({ error: 'failed' })
    await act(async () => fireEvent.click(button))
    expect(signIn).toHaveBeenLastCalledWith('token-2')
    expect(start).toHaveBeenCalledTimes(1)
    expect(await screen.findByText(GUEST_ERRORS.failed)).toHaveFocus()
  })

  it('an expired token before the first one is used starts nothing', async () => {
    render(
      <GuestForm mode="start" label="Start the demo" seen={SEEN} autoStart />,
    )
    await act(async () => issue(null))
    expect(signIn).not.toHaveBeenCalled()
    expect(
      screen.getByRole('button', { name: 'Start the demo' }),
    ).toBeDisabled()
  })

  it('without autoStart (a guest replacing their demo) a token starts nothing', async () => {
    render(
      <GuestForm
        mode="fresh"
        label="Start a fresh demo"
        seen={{ user: 'u', session: 's' }}
      />,
    )
    await act(async () => issue('token-1'))
    expect(signIn).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    expect(
      screen.getByRole('button', { name: 'Start a fresh demo' }),
    ).toBeEnabled()
  })

  it('a submit without a token is refused before any sign-in', async () => {
    render(
      <GuestForm mode="start" label="Start the demo" seen={SEEN} autoStart />,
    )
    // The button is disabled without a token; force the submit anyway.
    const form = screen.getByRole('button').closest('form')!
    await act(async () => form.requestSubmit())
    expect(await screen.findByText(GUEST_ERRORS.captcha)).toHaveFocus()
    expect(signIn).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
  })

  it('submits during an attempt are dropped, not queued behind it', async () => {
    let refuse!: (r: { error: 'captcha' }) => void
    signIn.mockReturnValueOnce(new Promise((r) => (refuse = r)))
    render(
      <GuestForm mode="start" label="Start the demo" seen={SEEN} autoStart />,
    )
    await act(async () => issue('token-1'))
    expect(signIn).toHaveBeenCalledTimes(1)
    const form = screen.getByRole('button').closest('form')!
    await act(async () => {
      form.requestSubmit()
      form.requestSubmit()
    })
    await act(async () => refuse({ error: 'captcha' }))
    expect(await screen.findByText(GUEST_ERRORS.captcha)).toHaveFocus()
    // Nothing ran later with the spent token.
    await act(async () => new Promise((r) => setTimeout(r, 20)))
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(start).not.toHaveBeenCalled()
  })
})
