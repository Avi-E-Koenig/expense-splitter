import Link from 'next/link'
import { connection } from 'next/server'
import { signOut } from '@/app/(account)/actions'
import { currentClaims } from '@/lib/auth/session'

const BUTTON =
  'inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm font-semibold hover:bg-bg-tertiary'

/**
 * The header's account area: "Sign in"; for a guest, "Save your demo"
 * (#18); or the account's email and "Sign out" (a POST: a link could be
 * triggered by a prefetch or another site). A guest gets no "Sign out":
 * one click would lose the demo for good.
 */
export async function AuthNav() {
  await connection()
  const claims = await currentClaims()
  if (!claims) {
    return (
      <Link href="/sign-in" className={BUTTON}>
        Sign in
      </Link>
    )
  }
  if (claims.is_anonymous) {
    return (
      <div className="flex min-w-0 items-center gap-3">
        <span className="hidden text-sm text-text-secondary sm:inline">
          Guest
        </span>
        <Link href="/sign-up" className={BUTTON}>
          Save your demo
        </Link>
      </div>
    )
  }
  const account = {
    email: typeof claims.email === 'string' ? claims.email : '',
  }
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span
        className="hidden max-w-48 truncate text-sm text-text-secondary sm:inline"
        title={account.email}
      >
        {account.email}
      </span>
      <SignOutButton />
    </div>
  )
}

function SignOutButton() {
  return (
    <form action={signOut}>
      <button type="submit" className={BUTTON}>
        Sign out
      </button>
    </form>
  )
}

/** Same footprint while the session is read: no layout shift. */
export function AuthNavPlaceholder() {
  return <span aria-hidden className="inline-block h-11 w-20" />
}
