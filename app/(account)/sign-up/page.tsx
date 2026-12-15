import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { GuestNotice } from '@/components/auth/notices'
import { SignUpForm } from '@/components/auth/sign-up-form'
import { landingPath } from '@/lib/auth/redirect'
import { currentClaims } from '@/lib/auth/session'

export const metadata: Metadata = {
  title: 'Create an account · Expense Splitter',
}

export default function SignUpPage() {
  return (
    <>
      <h1 className="text-2xl font-extrabold">Create an account</h1>
      <Suspense>
        <SignUp />
      </Suspense>
    </>
  )
}

async function SignUp() {
  await connection()
  const claims = await currentClaims()
  if (claims && !claims.is_anonymous) redirect(await landingPath())
  return (
    <>
      {claims?.is_anonymous && (
        <GuestNotice action="Confirming the new account" />
      )}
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
