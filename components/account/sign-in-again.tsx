import { signInAgain } from '@/app/settings/delete-account/actions'

/**
 * Deleting needs a sign-in under 10 minutes old. This signs out and goes
 * to sign-in, which brings the user back to the delete page.
 */
export function SignInAgain() {
  return (
    <form action={signInAgain} className="mt-4">
      <button
        type="submit"
        className="min-h-11 rounded-md bg-accent px-5 font-semibold text-white hover:bg-accent-hover dark:text-bg-primary"
      >
        Sign in again
      </button>
    </form>
  )
}

export const STALE_SIGN_IN =
  'To delete your account, sign in again first. Your last sign-in was more than 10 minutes ago.'
