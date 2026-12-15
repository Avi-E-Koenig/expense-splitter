'use client'

import { type RefObject, useEffect } from 'react'
import type { FormState } from '@/app/(account)/actions'

/**
 * The form's result, in a live region that is always in the page (a
 * region added together with its text is often not announced). After a
 * submit with field errors, focus moves to the first invalid field.
 */
export function FormMessage({
  state,
  form,
  success,
}: {
  state: FormState
  form: RefObject<HTMLFormElement | null>
  /** Text for a successful result (sent or done). */
  success?: string
}) {
  useEffect(() => {
    form.current
      ?.querySelector<HTMLInputElement>('[aria-invalid="true"]')
      ?.focus()
  }, [state, form])
  const ok = state.sent || state.done
  // A request for a reauthentication code is a step, not an error.
  const info = !ok && state.reauth && !state.fields
  return (
    <p
      aria-live="polite"
      className={ok || info ? 'text-text-primary' : 'text-error'}
    >
      {ok ? success : state.message}
    </p>
  )
}
