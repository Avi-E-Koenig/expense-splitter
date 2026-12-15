'use client'

import { useRef } from 'react'
import { signIn } from '@/app/(account)/actions'
import { Field } from './field'
import { FormMessage } from './form-message'
import { SubmitButton } from './submit-button'
import { useCaptchaAction } from './use-captcha-action'

export function SignInForm({ next }: { next: string }) {
  const form = useRef<HTMLFormElement>(null)
  const { state, formAction, pending, ready, captcha } = useCaptchaAction(
    signIn,
    'sign-in',
  )
  return (
    <form
      ref={form}
      action={formAction}
      noValidate
      className="mt-6 flex flex-col gap-4"
    >
      <input type="hidden" name="next" value={next} />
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
        autoComplete="current-password"
        required
        error={state.fields?.password}
      />
      {captcha}
      <FormMessage state={state} form={form} />
      <SubmitButton
        disabled={!ready}
        pending={pending}
        pendingText="Signing in…"
      >
        Sign in
      </SubmitButton>
    </form>
  )
}
