import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { SaveGuestForm } from '@/components/auth/save-guest-form'
import { SignUpForm } from '@/components/auth/sign-up-form'
import { landingPath } from '@/lib/auth/redirect'
import { currentClaims } from '@/lib/auth/session'

export const metadata: Metadata = {
  title: 'Create an account · Expense Splitter',
}

export default function SignUpPage() {
  return (
    <Suspense fallback={<div className="h-8" />}>
      <SignUp />
    </Suspense>
  )
}

async function SignUp() {
  await connection()
  const claims = await currentClaims()
  if (claims && !claims.is_anonymous) redirect(await landingPath())
  if (claims?.is_anonymous) {
    // A guest keeps their demo: the same user gains an email (#18).
    return (
      <>
        <h1 className="text-2xl font-extrabold">
          Save your demo as an account
        </h1>
        <p className="mt-2 text-text-secondary">
          Everything you’ve changed stays, under the same account. We’ll email
          you a link to confirm the address; then you’ll set a password.
        </p>
        <SaveGuestForm user={claims.sub} />
        <p className="mt-6 text-sm text-text-secondary">
          Have an account already? Signing in to it leaves this demo.{' '}
          <Link href="/sign-in" className="text-accent underline">
            Sign in
          </Link>
        </p>
      </>
    )
  }
  return (
    <>
      <h1 className="text-2xl font-extrabold">Create an account</h1>
      <SignUpForm />
      <p className="mt-6 text-sm text-text-secondary">
        Have an account?{' '}
        <Link href="/sign-in" className="text-accent underline">
          Sign in
        </Link>
      </p>
    </>
  )
}
