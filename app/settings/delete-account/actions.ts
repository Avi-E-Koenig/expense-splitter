'use server'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import {
  isConfirmed,
  isRecentSignInNow,
  rpcFailure,
} from '@/lib/account/deletion'
import { createAdminClient } from '@/lib/supabase/admin'
import { createActionClient } from '@/lib/supabase/server'

/** What the delete form shows after a submit. */
export type DeleteState = {
  message?: string
  /** The confirm field's error. */
  field?: string
  /** The sign-in is too old: the form offers "Sign in again". */
  stale?: boolean
  /** The data is gone but the Auth user is not: a retry finishes it. */
  partial?: boolean
  /** The data step's answer was lost: it may or may not have run. */
  unknown?: boolean
  /** The account shown isn't the one signed in any more. */
  ended?: boolean
}

const text = (data: FormData, name: string) => {
  const v = data.get(name)
  return typeof v === 'string' ? v : ''
}

/**
 * Deletes the signed-in account (#28). Two steps, each safe to repeat:
 * 1. delete_account_data(plan) as the user: the database takes the user
 *    from the JWT, checks the sign-in age and that the plan shown is still
 *    the plan, transfers or deletes owned groups and makes the user's
 *    members name-only. RLS hides everything from then on.
 * 2. auth.admin.deleteUser with the secret key: the sign-in itself.
 * If step 2 fails the user is still signed in with nothing left; the
 * form says so and a retry runs both steps again (step 1 is a no-op).
 *
 * The identity comes from getUser() (asked of Auth, not just the JWT),
 * and must be the one the page showed (`user`). The sign-in must be
 * under 10 minutes old (amr), checked here, not only on the page.
 */
export async function deleteAccount(
  previous: DeleteState,
  data: FormData,
): Promise<DeleteState> {
  return carry(previous, await attempt(data))
}

/**
 * An earlier attempt's outcome outlives this one (GPT round 2, #3): after
 * a partial deletion the data is gone, and after an unknown outcome it
 * may be. A refusal of this attempt then keeps that state and speaks
 * only for itself; a field error keeps it silently. A stale sign-in, a
 * changed account, a new partial or unknown result replace it.
 */
function carry(previous: DeleteState, result: DeleteState): DeleteState {
  if (result.stale || result.ended || result.partial || result.unknown) {
    return result
  }
  if (previous.partial) {
    return {
      ...result,
      partial: true,
      ...(result.field ? {} : { message: PARTIAL }),
    }
  }
  if (previous.unknown) {
    return {
      ...result,
      unknown: true,
      ...(result.field ? {} : { message: ATTEMPT_REFUSED }),
    }
  }
  return result
}

async function attempt(data: FormData): Promise<DeleteState> {
  if (!isConfirmed(text(data, 'confirm'))) {
    return { field: 'Type DELETE in capitals to confirm.' }
  }
  const supabase = await createActionClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user || user.is_anonymous || user.id !== text(data, 'user')) {
    return { ended: true, message: SIGNED_OUT }
  }
  const { data: claims } = await supabase.auth.getClaims()
  if (!claims || !isRecentSignInNow(claims.claims)) {
    return { stale: true }
  }

  // Built before anything is deleted: without it (a preview, a missing
  // key) step 2 can't run, so step 1 must not either.
  let admin: ReturnType<typeof createAdminClient>
  try {
    admin = createAdminClient()
  } catch {
    return { message: UNAVAILABLE }
  }

  const { error } = await supabase.rpc('delete_account_data', {
    p_plan: text(data, 'plan'),
  })
  if (error) {
    // The database's own checks (GPT #1 and #3 on #114).
    if (error.message === 'REAUTH_REQUIRED') return { stale: true }
    if (error.message === 'PLAN_CHANGED') {
      redirect('/settings/delete-account?changed=1')
    }
    if (rpcFailure(error) === 'unknown') {
      return { unknown: true, message: UNCERTAIN }
    }
    // Rolled back: this attempt changed nothing (carry() words it when an
    // earlier attempt may have).
    return { message: NOTHING_DELETED }
  }

  if (!(await deleteAuthUser(admin, user.id))) {
    return { partial: true, message: PARTIAL }
  }

  await clearSession()
  redirect('/account-deleted')
}

/** Signs out, then sign-in brings the user back here with a fresh amr. */
export async function signInAgain() {
  await clearSession()
  redirect('/sign-in?next=%2Fsettings%2Fdelete-account')
}

/** True when the Auth user is gone (now or by an earlier attempt). */
async function deleteAuthUser(
  admin: ReturnType<typeof createAdminClient>,
  id: string,
): Promise<boolean> {
  try {
    const { error } = await admin.auth.admin.deleteUser(id)
    // Gone already (an earlier attempt): Auth's own code, not any 404.
    return !error || error.code === 'user_not_found'
  } catch {
    return false
  }
}

/**
 * Local sign-out. Auth answers 401/404 for a deleted user and supabase-js
 * still clears the session; if it errors anyway, drop the cookies here
 * (as the header's sign-out does).
 */
async function clearSession() {
  let failed = false
  try {
    const supabase = await createActionClient()
    failed = !!(await supabase.auth.signOut({ scope: 'local' })).error
  } catch {
    failed = true
  }
  if (failed) {
    const store = await cookies()
    for (const { name } of store.getAll()) {
      if (name.startsWith('sb-')) store.delete(name)
    }
  }
}

const SIGNED_OUT =
  'You’re no longer signed in to the account shown. Reload the page.'
const UNAVAILABLE =
  'Deleting an account isn’t available here. Nothing was deleted.'
const UNCERTAIN =
  'We couldn’t confirm whether your account was deleted. Reload the page to see where things stand.'
const ATTEMPT_REFUSED =
  'This attempt didn’t delete anything, but an earlier attempt may have. Reload the page to see where things stand.'
const NOTHING_DELETED =
  'We couldn’t delete your account. Nothing was deleted. Try again in a moment.'
const PARTIAL =
  'Your groups and data are removed, but we couldn’t finish deleting your sign-in. Try again.'
