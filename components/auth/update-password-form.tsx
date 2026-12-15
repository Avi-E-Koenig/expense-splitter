'use client'

import Link from 'next/link'
import { useActionState, useEffect, useRef, useState } from 'react'
import { type FormState, updatePassword } from '@/app/(account)/actions'
import { Field } from './field'
import { FormMessage } from './form-message'
import { SubmitButton } from './submit-button'

/**
 * No CAPTCHA: only a signed-in account gets here (usually from a reset
 * link). `user` and `session` are who the page showed: the action
 * changes nothing if someone else is signed in by the submit.
 *
 * The passwords and the code are controlled inputs so they survive the round trip
 * when Auth asks for a reauthentication code (React resets uncontrolled
 * fields after an action). They are cleared once saved, and when the
 * account shown is gone (`ended`). The page keys this form by account
 * and session, so a new identity starts it fresh.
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
  const [code, setCode] = useState('')
  const [state, formAction, pending] = useActionState(submit, {
    email: '',
  })
  // Reacting to a new action result during render (React's pattern for
  // state that follows an input), not in an effect.
  const [seen, setSeen] = useState(state)
  // After a code email, "Send a new code" waits a minute (Auth also
  // rate-limits per user). The minute runs from the last email: the timer
  // follows the count of emails, so a failed submit doesn't restart it.
  const [cooling, setCooling] = useState(false)
  const [emails, setEmails] = useState(0)
  if (state !== seen) {
    setSeen(state)
    if (state.done || state.ended) {
      setPassword('')
      setConfirm('')
      setCode('')
    }
    if (state.codeSent) {
      // A new code replaces the old one.
      setCode('')
      setCooling(true)
      setEmails((n) => n + 1)
    }
  }
  useEffect(() => {
    if (emails === 0) return
    const timer = setTimeout(() => setCooling(false), RESEND_AFTER_MS)
    return () => clearTimeout(timer)
  }, [emails])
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
      {state.reauth && <input type="hidden" name="step" value="reauth" />}
      {state.reauth && (
        <Field
          label="Code from the email"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          required
          value={code}
          onChange={(e) => setCode(e.target.value)}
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
          disabled={pending || !!state.ended}
          pending={pending}
          pendingText="Saving…"
        >
          Save password
        </SubmitButton>
      )}
      {/* After Save in the DOM: Enter in a field submits the first button. */}
      {state.reauth && !state.done && (
        <>
          <button
            type="submit"
            name="intent"
            value="resend"
            formNoValidate
            disabled={pending || cooling}
            aria-describedby="resend-hint"
            className="self-start text-sm font-semibold text-accent underline underline-offset-4 disabled:text-text-secondary disabled:no-underline"
          >
            Send a new code
          </button>
          <p id="resend-hint" className="-mt-2 text-sm text-text-secondary">
            Codes expire. You can ask for a new one a minute after the last.
          </p>
        </>
      )}
    </form>
  )
}

const RESEND_AFTER_MS = 60_000

const UNREACHABLE =
  'We couldn’t reach the server. Check your connection and try again.'

/**
 * The action, with transport failures caught: when the response isn't the
 * action's (offline, or the proxy's 503 while Auth can't be asked), Next
 * rejects the call. The form then keeps the step it was on (the code field,
 * the typed passwords) and says to try again.
 */
async function submit(previous: FormState, data: FormData) {
  try {
    return await updatePassword(previous, data)
  } catch {
    return {
      email: '',
      ...(previous.reauth ? { reauth: true } : {}),
      message: UNREACHABLE,
    }
  }
}
