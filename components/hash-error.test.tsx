import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { HashError } from './hash-error'

afterEach(() => window.history.replaceState(null, '', '/'))

const at = (hash: string) => window.history.replaceState(null, '', `/${hash}`)

describe('HashError', () => {
  it('names an expired link and drops the fragment', async () => {
    at('#error=access_denied&error_code=otp_expired&error_description=x')
    render(<HashError />)
    expect(
      await screen.findByText(/That email link has expired/),
    ).toBeInTheDocument()
    expect(window.location.hash).toBe('')
  })

  it.each(['__proto__', 'constructor', 'toString', 'unknown_code'])(
    'error_code=%s gets the generic message',
    async (code) => {
      at(`#error=access_denied&error_code=${code}`)
      render(<HashError />)
      expect(
        await screen.findByText(/That sign-in link didn’t work/),
      ).toBeInTheDocument()
    },
  )

  it('shows nothing without an error', () => {
    at('#section')
    const { container } = render(<HashError />)
    expect(container.textContent).toBe('')
    expect(window.location.hash).toBe('#section')
  })
})
