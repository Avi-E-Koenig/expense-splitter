import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { NOBODY, parseLinkQuery, type LinkType } from '@/lib/auth/email-link'
import { isRetryable } from '@/lib/auth/forms'
import { createReadOnlyClient } from '@/lib/supabase/server'
import { confirmEmailLink } from './actions'

export const metadata: Metadata = {
  title: 'Confirm · Expense Splitter',
  // The URL holds a one-time token: never send it to another site.
  referrer: 'no-referrer',
  robots: { index: false },
}

const COPY: Record<LinkType, { title: string; action: string }> = {
  signup: { title: 'Confirm your email', action: 'Confirm and sign in' },
  recovery: { title: 'Reset your password', action: 'Continue' },
  email_change: { title: 'Confirm your new email', action: 'Confirm' },
}

/**
 * Landing page for token_hash email links. Opening it changes nothing: a
 * mail scanner or a link someone else sent can't sign anyone in. The
 * button POSTs the token, and when someone is already signed in (an
 * account or a guest) the page says what continuing replaces.
 */
export default function ConfirmPage({
  searchParams,
}: PageProps<'/auth/confirm'>) {
  return (
    <main className="mx-auto max-w-content px-4 py-16">
      <Suspense>
        <Confirm searchParams={searchParams} />
      </Suspense>
    </main>
  )
}

async function Confirm({
  searchParams,
}: Pick<PageProps<'/auth/confirm'>, 'searchParams'>) {
  // Per request, never prerendered: it reads this visitor's session.
  await connection()
  const raw = await searchParams
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(raw)) {
    for (const v of [value].flat()) if (v !== undefined) params.append(name, v)
  }
  const link = parseLinkQuery(params)
  if (link.kind !== 'token') redirect('/sign-in?error=link')

  const supabase = await createReadOnlyClient()
  const { data, error } = await supabase.auth.getClaims()
  const claims = data?.claims
  const copy = COPY[link.type]

  // Auth can't say who's signed in here (a guest's session may be): no
  // button, so nothing can replace it. The link still works on a reload.
  if (error && isRetryable(error)) {
    return (
      <>
        <h1 className="text-2xl font-extrabold">{copy.title}</h1>
        <p className="mt-4 rounded-md border border-border bg-bg-tertiary p-3">
          We couldn’t check who’s signed in here just now. Nothing has changed.
          Reload this page in a moment to continue.
        </p>
      </>
    )
  }

  return (
    <>
      <h1 className="text-2xl font-extrabold">{copy.title}</h1>
      {params.get('unchecked') === '1' && (
        <p className="mt-4 rounded-md border border-border bg-bg-tertiary p-3">
          We couldn’t check who’s signed in here, so nothing changed. Check
          below, then choose again.
        </p>
      )}
      {params.get('changed') === '1' && (
        <p className="mt-4 rounded-md border border-border bg-bg-tertiary p-3">
          Who’s signed in here changed since this page opened (another tab,
          perhaps). Check below, then choose again.
        </p>
      )}
      {claims?.is_anonymous && link.type === 'email_change' ? (
        <p className="mt-4">
          Confirming saves your guest demo as an account with this email.
          Everything you’ve changed stays. Next, you’ll set a password.
        </p>
      ) : claims?.is_anonymous ? (
        <p className="mt-4">
          You’re using a guest session in this browser. Continuing signs you in
          with the account from this email instead, and you’ll leave the guest
          session.
        </p>
      ) : claims ? (
        <p className="mt-4">
          You’re signed in as{' '}
          <strong>
            {typeof claims.email === 'string'
              ? claims.email
              : 'another account'}
          </strong>
          . Continuing signs you in with the account from this email instead.
        </p>
      ) : null}
      <form action={confirmEmailLink} className="mt-8 flex flex-wrap gap-3">
        <input type="hidden" name="token_hash" value={link.tokenHash} />
        <input type="hidden" name="type" value={link.type} />
        <input type="hidden" name="next" value={link.next} />
        {/* The action verifies only if this is still who's signed in. */}
        <input type="hidden" name="seen" value={claims?.sub ?? NOBODY} />
        <button
          type="submit"
          className="min-h-11 rounded-md bg-accent px-5 font-semibold text-white hover:bg-accent-hover dark:text-bg-primary"
        >
          {copy.action}
        </button>
        {claims && (
          <Link
            href="/"
            className="inline-flex min-h-11 items-center rounded-md border border-border px-5 font-semibold hover:bg-bg-tertiary"
          >
            {claims.is_anonymous ? 'Stay a guest' : 'Stay signed in'}
          </Link>
        )}
      </form>
    </>
  )
}
