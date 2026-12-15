'use client'

import Link from 'next/link'
import { useActionState, useRef } from 'react'
import { updatePassword } from '@/app/(account)/actions'
import { Field } from './field'
import { FormMessage } from './form-message'
import { SubmitButton } from './submit-button'

/** No CAPTCHA: only a signed-in user (usually from a reset link) gets here. */
export function UpdatePasswordForm() {
  const form = useRef<HTMLFormElement>(null)
  const [state, formAction, pending] = useActionState(updatePassword, {
    email: '',
  })
  return (
    <form
      ref={form}
      action={formAction}
      noValidate
      className="mt-6 flex flex-col gap-4"
    >
      <Field
        label="New password"
        name="password"
        type="password"
        autoComplete="new-password"
        required
        minLength={8}
        hint="At least 8 characters."
        error={state.fields?.password}
      />
      <Field
        label="Repeat the new password"
        name="confirm"
        type="password"
        autoComplete="new-password"
        required
      />
      <FormMessage
        state={state}
        form={form}
        success="Your password is updated."
      />
      {state.done ? (
        <Link
          href="/"
          className="inline-flex min-h-11 items-center justify-center rounded-md border border-border px-5 font-semibold hover:bg-bg-tertiary"
        >
          Continue
        </Link>
      ) : (
        <SubmitButton
          disabled={pending}
          pending={pending}
          pendingText="Saving…"
        >
          Save password
        </SubmitButton>
      )}
    </form>
  )
}
