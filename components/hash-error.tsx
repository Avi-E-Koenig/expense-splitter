'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'

// A Map, not an object: a code like "constructor" or "__proto__" must
// not reach Object.prototype.
const MESSAGES = new Map([
  ['otp_expired', 'That email link has expired or was already used.'],
])
const FALLBACK = 'That sign-in link didn’t work.'

/**
 * Supabase reports a failed link in the URL fragment
 * (/#error=access_denied&error_code=otp_expired&…). The fragment never
 * reaches the server, so this reads it in the browser, shows a message in
 * a live region (always in the page, so the text is announced) and drops
 * the fragment so a reload or a shared URL doesn't repeat it.
 */
export function HashError() {
  const [message, setMessage] = useState<string | null>(null)
  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.slice(1))
    if (!hash.has('error')) return
    window.history.replaceState(
      window.history.state,
      '',
      window.location.pathname + window.location.search,
    )
    // Read once on load, from outside React: an effect is the place.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMessage(MESSAGES.get(hash.get('error_code') ?? '') ?? FALLBACK)
  }, [])

  return (
    <div aria-live="polite" className="mx-auto max-w-page px-4">
      {message && (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-md border border-error p-3">
          <p className="grow">
            {message} Ask for a new one:{' '}
            <Link href="/forgot-password" className="text-accent underline">
              reset your password
            </Link>{' '}
            or{' '}
            <Link href="/sign-up" className="text-accent underline">
              sign up again
            </Link>
            .
          </p>
          <button
            type="button"
            onClick={() => setMessage(null)}
            className="min-h-11 rounded-md border border-border px-4 text-sm font-semibold hover:bg-bg-tertiary"
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  )
}
