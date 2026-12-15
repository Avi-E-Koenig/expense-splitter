import Link from 'next/link'
import { connection } from 'next/server'
import { signOut } from '@/app/(account)/actions'
import { currentAccount } from '@/lib/auth/session'

const BUTTON =
  'inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm font-semibold hover:bg-bg-tertiary'

/**
 * The header's account area: "Sign in", or the account's email and
 * "Sign out" (a POST: a link could be triggered by a prefetch or another
 * site). A guest sees "Sign in".
 */
export async function AuthNav() {
  await connection()
  const account = await currentAccount()
  if (!account) {
    return (
      <Link href="/sign-in" className={BUTTON}>
        Sign in
      </Link>
    )
  }
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span
        className="hidden max-w-48 truncate text-sm text-text-secondary sm:inline"
        title={account.email}
      >
        {account.email}
      </span>
      <form action={signOut}>
        <button type="submit" className={BUTTON}>
          Sign out
        </button>
      </form>
    </div>
  )
}

/** Same footprint while the session is read: no layout shift. */
export function AuthNavPlaceholder() {
  return <span aria-hidden className="inline-block h-11 w-20" />
}
