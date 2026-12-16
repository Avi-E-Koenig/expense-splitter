'use client'

import { useActionState, useEffect, useRef, useState } from 'react'
import {
  type DeleteState,
  deleteAccount,
} from '@/app/settings/delete-account/actions'
import { Field } from '@/components/auth/field'
import { CONFIRM_WORD } from '@/lib/account/deletion'
import { STALE_SIGN_IN, SignInAgain } from './sign-in-again'

const DANGER =
  'min-h-11 rounded-md bg-error px-5 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60 dark:text-bg-primary'

/**
 * The typed confirmation and the button. `user` is the account the page
 * showed: the action refuses if someone else is signed in by the submit.
 * The confirm text is controlled so it survives a failed attempt (React
 * resets uncontrolled fields after an action), and a retry is one click.
 */
export function DeleteAccountForm({
  user,
  plan,
}: {
  user: string
  /** The preview's plan hash: what the user is confirming. */
  plan: string
}) {
  const form = useRef<HTMLFormElement>(null)
  const [confirm, setConfirm] = useState('')
  const [state, formAction, pending] = useActionState(submit, {})
  // A field refusal focuses the field once it is enabled again.
  useEffect(() => {
    if (state.field && !pending) {
      form.current?.querySelector<HTMLInputElement>('[name="confirm"]')?.focus()
    }
  }, [state, pending])
  const message = state.stale ? STALE_SIGN_IN : (state.message ?? '')
  return (
    <>
      <form
        ref={form}
        action={formAction}
        noValidate
        className="mt-6 flex flex-col gap-4"
      >
        <input type="hidden" name="user" value={user} />
        <input type="hidden" name="plan" value={plan} />
        <Field
          label={`Type ${CONFIRM_WORD} to confirm`}
          name="confirm"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          error={state.field}
          readOnly={pending}
        />
        <p
          aria-live="polite"
          aria-atomic="true"
          className={`empty:sr-only ${state.partial || !state.stale ? 'text-error' : ''}`}
        >
          {message}
        </p>
        <button
          type="submit"
          disabled={pending || !!state.ended || !!state.stale}
          className={DANGER}
        >
          {pending
            ? 'Deleting…'
            : state.partial
              ? 'Try again'
              : 'Delete my account'}
        </button>
      </form>
      {state.stale && <SignInAgain />}
    </>
  )
}

// The action may have run before the answer was lost (GPT #4 on #115).
const UNREACHABLE =
  'We couldn’t confirm whether your account was deleted. Check your connection, then reload the page to see where things stand.'

/** Transport failures (offline, a 503) keep the form and say so. */
async function submit(previous: DeleteState, data: FormData) {
  try {
    return await deleteAccount(previous, data)
  } catch (e) {
    // redirect() throws on success: let Next handle it.
    if (isRedirect(e)) throw e
    // The outcome is now unknown (unless already partial: data gone).
    return {
      ...(previous.partial ? { partial: true } : { unknown: true }),
      message: UNREACHABLE,
    }
  }
}

function isRedirect(e: unknown) {
  const digest = (e as { digest?: unknown } | null)?.digest
  return typeof digest === 'string' && digest.startsWith('NEXT_REDIRECT')
}
