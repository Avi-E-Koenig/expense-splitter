'use client'

import Link from 'next/link'
import { useActionState, useRef, useState } from 'react'
import { updatePassword } from '@/app/(account)/actions'
import { Field } from './field'
import { FormMessage } from './form-message'
import { SubmitButton } from './submit-button'

/**
 * No CAPTCHA: only a signed-in account gets here (usually from a reset
 * link). `user` and `session` are who the page showed: the action
 * changes nothing if someone else is signed in by the submit.
 *
 * The passwords are controlled inputs so they survive the round trip
 * when Auth asks for a reauthentication code (React resets uncontrolled
 * fields after an action).
 */
export function UpdatePasswordForm({
  user,
  session,
}: {
  user: string
  session: string
}) {
  const form = useRef<HTMLFormElement>(null)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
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
      <input type="hidden" name="user" value={user} />
      <input type="hidden" name="session" value={session} />
      <Field
        label="New password"
        name="password"
        type="password"
        autoComplete="new-password"
        required
        minLength={8}
        hint="At least 8 characters."
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        error={state.fields?.password}
      />
      <Field
        label="Repeat the new password"
        name="confirm"
        type="password"
        autoComplete="new-password"
        required
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
      />
      {state.reauth && (
        <Field
          label="Code from the email"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          required
          error={state.fields?.code}
        />
      )}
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
