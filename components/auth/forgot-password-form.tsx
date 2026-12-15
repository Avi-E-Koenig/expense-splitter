'use client'

import { useRef } from 'react'
import { requestReset } from '@/app/(account)/actions'
import { RESET_SENT } from '@/lib/auth/forms'
import { Field } from './field'
import { FormMessage } from './form-message'
import { SubmitButton } from './submit-button'
import { useCaptchaAction } from './use-captcha-action'

export function ForgotPasswordForm() {
  const form = useRef<HTMLFormElement>(null)
  const { state, formAction, pending, ready, captcha } = useCaptchaAction(
    requestReset,
    'reset',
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
      {captcha}
      <FormMessage state={state} form={form} success={RESET_SENT} />
      <SubmitButton disabled={!ready} pending={pending} pendingText="Sending…">
        Send reset link
      </SubmitButton>
    </form>
  )
}
