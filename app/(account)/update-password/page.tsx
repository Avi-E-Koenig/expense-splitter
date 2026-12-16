import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { signOut } from '@/app/(account)/actions'
import { UpdatePasswordForm } from '@/components/auth/update-password-form'
import { passwordPending } from '@/lib/auth/password-pending'
import { currentClaims } from '@/lib/auth/session'

export const metadata: Metadata = {
  title: 'Choose a new password · Expense Splitter',
  robots: { index: false },
}

export default function UpdatePasswordPage() {
  return (
    <Suspense fallback={<div className="h-8" />}>
      <UpdatePassword />
    </Suspense>
  )
}

/**
 * Needs an account session: the proxy sends signed-out visitors to
 * sign-in (PROTECTED_PREFIXES), and a guest has no password to change.
 * A reset link signs in first (/auth/confirm), then lands here.
 */
async function UpdatePassword() {
  await connection()
  const claims = await currentClaims()
  if (!claims || claims.is_anonymous) {
    redirect('/sign-in?next=%2Fupdate-password')
  }
  const email = typeof claims.email === 'string' ? claims.email : 'your account'
  const form = (
    <UpdatePasswordForm
      key={`${claims.sub}:${String(claims.session_id ?? '')}`}
      user={claims.sub}
      session={typeof claims.session_id === 'string' ? claims.session_id : ''}
    />
  )
  // A guest who just saved their demo (#18, D6): the proxy keeps them
  // here until a password is set. Signing out is the only other way on.
  if (passwordPending(claims)) {
    return (
      <>
        <h1 className="text-2xl font-extrabold">Set a password to finish</h1>
        <p className="mt-2 text-text-secondary">
          Your demo is saved as{' '}
          <strong className="text-text-primary">{email}</strong>. Set a password
          to sign in with it; until then, the app waits here.
        </p>
        {form}
        <form action={signOut} className="mt-6 text-sm text-text-secondary">
          <button
            type="submit"
            className="min-h-11 text-accent underline underline-offset-2"
          >
            Sign out for now
          </button>
          <p>
            To come back without a password, use “Forgot your password?” on the
            sign-in page with this email.
          </p>
        </form>
      </>
    )
  }
  return (
    <>
      <h1 className="text-2xl font-extrabold">Choose a new password</h1>
      <p className="mt-2 text-text-secondary">
        For <strong className="text-text-primary">{email}</strong>.
      </p>
      {form}
    </>
  )
}
