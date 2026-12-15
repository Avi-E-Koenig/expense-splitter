'use server'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { createActionClient } from '@/lib/supabase/server'
import {
  detachedClient,
  seedFirstGroup,
  sessionUser,
  type PendingCookie,
} from './handoff'
import {
  GUEST_MODES,
  NOBODY,
  type GuestError,
  type GuestMode,
  type GuestState,
} from './state'

/** One non-empty string value for `name`, or null (missing or repeated). */
function one(data: FormData, name: string) {
  const values = data.getAll(name)
  return values.length === 1 && typeof values[0] === 'string' && values[0]
    ? values[0]
    : null
}

const isMode = (v: string | null): v is GuestMode =>
  (GUEST_MODES as readonly (string | null)[]).includes(v)

/**
 * The guest form's POST. Next runs a Server Action only for a same-origin
 * POST, so opening or prefetching /guest never gets here.
 *
 * start / fresh: the browser has already signed a new guest in (so Auth's
 * per-IP limit sees the visitor, see browser-sign-in.ts) and sends its
 * tokens. Here they are verified with Auth, the new guest is seeded, and
 * only then does this browser's session change: the old guest's session
 * is revoked and the new one's cookies are set. A failure before that
 * leaves the old session as it was.
 *
 * seed: a guest whose seed failed earlier retries it with their own
 * session; seed_guest() is idempotent, so no CAPTCHA or new sign-in.
 *
 * Nothing here trusts an id from the form: identities come from Auth.
 * seen_user / seen_session only bind the request to the session the page
 * showed, so a stale tab can't replace a session it never displayed.
 */
export async function startGuestDemo(
  _prev: GuestState,
  formData: FormData,
): Promise<GuestState> {
  const mode = one(formData, 'mode')
  const seenUser = one(formData, 'seen_user')
  const seenSession = one(formData, 'seen_session')
  if (!isMode(mode) || !seenUser || !seenSession) return { error: 'failed' }
  const access = one(formData, 'access_token')
  const refresh = one(formData, 'refresh_token')
  if (mode !== 'seed' && (!access || !refresh)) return { error: 'failed' }

  let target: string
  try {
    // Cookie writes go through next/headers: a failed write throws here.
    const current = await createActionClient()
    const claims = (await current.auth.getClaims()).data?.claims ?? null
    if (
      (claims?.sub ?? NOBODY) !== seenUser ||
      (claims?.session_id ?? NOBODY) !== seenSession
    ) {
      return { error: 'changed' }
    }

    let oldGuest = false
    if (claims) {
      const user = await sessionUser(current)
      if (user === 'unavailable') return { error: 'unavailable' }
      if (user && !user.is_anonymous) return { error: 'account' }
      oldGuest = user?.id === claims.sub
    }
    // fresh and seed act on the guest the page showed: it must still be one.
    if (mode !== 'start' && !oldGuest) return { error: 'changed' }

    if (mode === 'seed') {
      const first = await seedFirstGroup(current)
      if (!first) return { error: 'failed' }
      target = `/groups/${first}`
    } else {
      const handoff = await adoptNewGuest(access!, refresh!)
      if ('error' in handoff) return handoff
      // Nobody was signed in: keep the new guest even if the seed failed,
      // so a retry is a plain `seed` (no second sign-in).
      if (!handoff.first && oldGuest) return { error: 'failed' }
      // "local" drops the old session's cookies before revoking its refresh
      // token; a failed revoke still leaves it behind.
      if (oldGuest) await current.auth.signOut({ scope: 'local' })
      const store = await cookies()
      for (const { name, value, options } of handoff.cookies) {
        store.set(name, value, options)
      }
      if (!handoff.first) return { error: 'failed' }
      target = `/groups/${handoff.first}`
    }
  } catch {
    return { error: 'failed' }
  }
  // redirect() throws, so it stays outside the try.
  redirect(target)
}

/**
 * The browser's new tokens, verified with Auth (setSession asks getUser)
 * and required to be a guest, then seeded. Returns the session cookies to
 * set and the first group, or null when the seed failed.
 */
async function adoptNewGuest(
  accessToken: string,
  refreshToken: string,
): Promise<
  { cookies: PendingCookie[]; first: string | null } | { error: GuestError }
> {
  const fresh = detachedClient()
  const { data, error } = await fresh.supabase.auth.setSession({
    access_token: accessToken,
    refresh_token: refreshToken,
  })
  if (error || !data.user?.is_anonymous) return { error: 'failed' }
  const first = await seedFirstGroup(fresh.supabase)
  return { cookies: fresh.cookies(), first }
}
