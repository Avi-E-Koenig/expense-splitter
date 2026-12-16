'use client'

import { useActionState, useEffect, useRef } from 'react'
import type { GoogleState } from '@/app/(account)/google-actions'

type Props = {
  action: (state: GoogleState, data: FormData) => Promise<GoogleState>
  label: string
  /** Hidden fields the action reads (next, or the guest's user id). */
  fields?: Record<string, string>
}

/**
 * A Google button (#18 part B): its own small form, POSTing to a Google
 * action that leaves for Google. Render it only while GOOGLE_SIGN_IN_LIVE
 * is on (the action refuses otherwise). A press that doesn't leave shows
 * why in a live region that is always in the page, and focus comes back
 * (the button was disabled while pending, which drops it): to the button
 * for a retry, or to the message when the form has ended.
 */
export function GoogleButton({ action, label, fields = {} }: Props) {
  const [state, formAction, pending] = useActionState(action, {})
  const button = useRef<HTMLButtonElement>(null)
  const message = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (!state.message) return
    ;(state.ended ? message : button).current?.focus()
  }, [state])
  return (
    <form action={formAction} className="flex flex-col gap-2">
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <button
        ref={button}
        type="submit"
        disabled={pending || !!state.ended}
        className="inline-flex min-h-11 items-center justify-center gap-3 rounded-md border border-border bg-surface px-5 font-semibold text-text-primary hover:bg-bg-tertiary disabled:cursor-not-allowed disabled:opacity-60"
      >
        <GoogleMark />
        {pending ? 'Opening Google…' : label}
      </button>
      <p
        ref={message}
        tabIndex={-1}
        aria-live="polite"
        className="text-sm text-error empty:sr-only"
      >
        {state.message}
      </p>
    </form>
  )
}

/** A line between the Google button and the email form. */
export function OrDivider() {
  return (
    <p className="my-6 flex items-center gap-3 text-sm text-text-secondary before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
      or use your email
    </p>
  )
}

/** Google's "G", as its sign-in branding guidelines ask. Decorative. */
function GoogleMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 48 48" className="size-5 shrink-0">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  )
}
