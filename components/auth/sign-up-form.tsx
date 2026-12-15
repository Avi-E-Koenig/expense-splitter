'use client'

import { useRef } from 'react'
import { signUp } from '@/app/(account)/actions'
import { SIGN_UP_SENT } from '@/lib/auth/forms'
import { Field } from './field'
import { FormMessage } from './form-message'
import { SubmitButton } from './submit-button'
import { useCaptchaAction } from './use-captcha-action'

export function SignUpForm() {
  const form = useRef<HTMLFormElement>(null)
  const { state, formAction, pending, ready, captcha } = useCaptchaAction(
    signUp,
    'sign-up',
  )
  return (
    <form
      ref={form}
      action={formAction}
      noValidate
      className="mt-6 flex flex-col gap-4"
    >
      <Field
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        required
        defaultValue={state.email}
        error={state.fields?.email}
      />
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="new-password"
        required
        minLength={8}
        hint="At least 8 characters."
        error={state.fields?.password}
      />
      {captcha}
      <FormMessage state={state} form={form} success={SIGN_UP_SENT} />
      <SubmitButton
        disabled={!ready}
        pending={pending}
        pendingText="Creating your account…"
      >
        Create account
      </SubmitButton>
    </form>
  )
}
