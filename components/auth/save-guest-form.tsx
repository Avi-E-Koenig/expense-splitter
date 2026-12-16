'use client'

import { useActionState, useRef } from 'react'
import { type FormState, saveGuest } from '@/app/(account)/actions'
import { Field } from './field'
import { FormMessage } from './form-message'
import { SubmitButton } from './submit-button'

/**
 * A guest saves their demo as an account (#18): an email only. No human
 * check: the guest solved one to exist, and Auth limits these emails per
 * user. `user` is the guest the page showed; the action checks it.
 */
export function SaveGuestForm({ user }: { user: string }) {
  const form = useRef<HTMLFormElement>(null)
  const [state, formAction, pending] = useActionState<FormState, FormData>(
    saveGuest,
    { email: '' },
  )
  return (
    <form
      ref={form}
      action={formAction}
      noValidate
      className="mt-6 flex flex-col gap-4"
    >
      <input type="hidden" name="user" value={user} />
      <Field
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        required
        defaultValue={state.email}
        error={state.fields?.email}
      />
      <FormMessage
        state={state}
        form={form}
        success={`Check your inbox at ${state.email} for a link to confirm it. Until you open it, nothing changes: you’re still a guest.`}
      />
      <SubmitButton
        disabled={pending || !!state.ended}
        pending={pending}
        pendingText="Sending…"
      >
        Email me a link
      </SubmitButton>
    </form>
  )
}
