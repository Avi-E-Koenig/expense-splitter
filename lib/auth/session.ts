import { cookies } from 'next/headers'
import { createReadOnlyClient } from '@/lib/supabase/server'

/**
 * Who is signed in, for display and navigation in Server Components:
 * the verified JWT claims (getClaims), or null. Not for anything that
 * deletes data or relies on identity: use getUser() there (docs/auth.md).
 *
 * Without a session cookie there is nobody to ask about: no Supabase call
 * (like the proxy), so signed-out pages render even without Supabase
 * config (CI's plain e2e job).
 */
export async function currentClaims() {
  const store = await cookies()
  if (!store.getAll().some(({ name }) => name.startsWith('sb-'))) return null
  const supabase = await createReadOnlyClient()
  const { data } = await supabase.auth.getClaims()
  return data?.claims ?? null
}

/** A signed-in account (not a guest) or null. */
export async function currentAccount() {
  const claims = await currentClaims()
  return claims && !claims.is_anonymous ? claims : null
}
