import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { GuestNotice, Notice } from '@/components/auth/notices'
import { SignInForm } from '@/components/auth/sign-in-form'
import { landingPath, safeNext } from '@/lib/auth/redirect'
import { currentClaims } from '@/lib/auth/session'

export const metadata: Metadata = { title: 'Sign in · Expense Splitter' }

export default function SignInPage({ searchParams }: PageProps<'/sign-in'>) {
  return (
    <>
      <h1 className="text-2xl font-extrabold">Sign in</h1>
      <Suspense>
        <SignIn searchParams={searchParams} />
      </Suspense>
    </>
  )
}

async function SignIn({
  searchParams,
}: Pick<PageProps<'/sign-in'>, 'searchParams'>) {
  // Per request: it reads the session and the query.
  await connection()
  const { next: rawNext, error } = await searchParams
  // "" when absent: the action then uses landingPath().
  const next = typeof rawNext === 'string' ? safeNext(rawNext) : ''
  const claims = await currentClaims()
  if (claims && !claims.is_anonymous) {
    // A failed link leaves the session as it was: say so instead of
    // silently moving on.
    if (error !== 'link') redirect(next || (await landingPath()))
    return (
      <>
        <Notice>
          That link has expired or was already used. You’re still signed in as{' '}
          <strong>
            {typeof claims.email === 'string' ? claims.email : 'your account'}
          </strong>
          .
        </Notice>
        <p className="mt-6">
          <Link
            href={next || (await landingPath())}
            className="text-accent underline"
          >
            Continue
          </Link>
        </p>
      </>
    )
  }

  return (
    <>
      {error === 'link' && (
        <Notice>
          That link has expired or was already used. Sign in below, or{' '}
          <Link href="/forgot-password" className="text-accent underline">
            reset your password
          </Link>{' '}
          to get a new one.
        </Notice>
      )}
      {error === 'unfinished' && (
        // A guest's email link was verified, but the new session couldn't
        // be written (#18): the save happened; a reset link finishes it.
        <Notice>
          Your email is confirmed, but we couldn’t finish signing you in. Use{' '}
          <Link href="/forgot-password" className="text-accent underline">
            Forgot your password?
          </Link>{' '}
          with that email to set a password and finish.
        </Notice>
      )}
      {claims?.is_anonymous && <GuestNotice action="Signing in" />}
      <SignInForm next={next} />
      <p className="mt-6 flex flex-col gap-2 text-sm text-text-secondary">
        <Link href="/forgot-password" className="text-accent underline">
          Forgot your password?
        </Link>
        <span>
          No account yet?{' '}
          <Link href="/sign-up" className="text-accent underline">
            Create one
          </Link>
        </span>
      </p>
    </>
  )
}
