import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { UpdatePasswordForm } from '@/components/auth/update-password-form'
import { currentClaims } from '@/lib/auth/session'

export const metadata: Metadata = {
  title: 'Choose a new password · Expense Splitter',
  robots: { index: false },
}

export default function UpdatePasswordPage() {
  return (
    <>
      <h1 className="text-2xl font-extrabold">Choose a new password</h1>
      <Suspense>
        <UpdatePassword />
      </Suspense>
    </>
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
  return (
    <>
      <p className="mt-2 text-text-secondary">
        For{' '}
        <strong className="text-text-primary">
          {typeof claims.email === 'string' ? claims.email : 'your account'}
        </strong>
        .
      </p>
      <UpdatePasswordForm
        key={`${claims.sub}:${String(claims.session_id ?? '')}`}
        user={claims.sub}
        session={typeof claims.session_id === 'string' ? claims.session_id : ''}
      />
    </>
  )
}
