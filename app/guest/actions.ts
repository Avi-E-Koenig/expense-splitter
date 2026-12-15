'use server'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { createActionClient } from '@/lib/supabase/server'
import {
  currentSession,
  detachedClient,
  exchangeGuestSession,
  type PendingCookie,
  revokeSession,
  seedFirstGroup,
  verifiedGuestToken,
} from './handoff'
import { GUEST_MODES, NOBODY, type GuestMode, type GuestState } from './state'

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
 * tokens. Here the access token is verified, the refresh token is
 * exchanged and must give back the same guest and session, the new guest
 * is seeded, its cookies are set, and only then is the old guest's
 * session revoked. A failure before the cookies are set leaves the old
 * session as it was.
 *
 * seed: a guest whose seed failed earlier retries it with their own
 * session; seed_guest() is idempotent, so no CAPTCHA or new sign-in.
 *
 * Nothing here trusts an id from the form: identities come from Auth, and
 * an Auth outage fails closed (never read as "nobody"). seen_user /
 * seen_session only bind the request to the session the page showed, so
 * a stale tab can't replace a session it never displayed.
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
    const now = await currentSession(current)
    if (now.kind === 'unavailable') return { error: 'unavailable' }
    const shown =
      now.kind === 'user'
        ? { user: now.user.id, session: now.sessionId }
        : { user: NOBODY, session: NOBODY }
    if (shown.user !== seenUser || shown.session !== seenSession) {
      return { error: 'changed' }
    }
    if (now.kind === 'user' && !now.user.is_anonymous) {
      return { error: 'account' }
    }
    const oldGuest = now.kind === 'user' ? now : null
    // fresh and seed act on the guest the page showed: it must still be one.
    if (mode !== 'start' && !oldGuest) return { error: 'changed' }

    if (mode === 'seed') {
      const first = await seedFirstGroup(current)
      if (!first) return { error: 'failed' }
      target = `/groups/${first}`
    } else {
      const fresh = detachedClient()
      const token = await verifiedGuestToken(fresh.supabase, access!)
      if (!token) return { error: 'failed' }
      // The current guest's own tokens sent back: not a new guest. Refused
      // before anything is exchanged, seeded or revoked.
      if (oldGuest && token.sub === oldGuest.user.id) {
        return { error: 'changed' }
      }
      if (!(await exchangeGuestSession(fresh.supabase, refresh!, token))) {
        return { error: 'failed' }
      }
      const first = await seedFirstGroup(fresh.supabase)
      // A failed seed keeps the old guest. With nobody signed in there is
      // nothing to lose: keep the new guest, so a retry is a plain `seed`.
      if (!first && oldGuest) return { error: 'failed' }
      await setSessionCookies(fresh.cookies())
      if (oldGuest && !(await revokeSession(oldGuest.accessToken))) {
        // The new session is set either way; the old one expires on its own.
        console.error('guest: revoking the replaced guest session failed')
      }
      if (!first) return { error: 'failed' }
      target = `/groups/${first}`
    }
  } catch {
    return { error: 'failed' }
  }
  // redirect() throws, so it stays outside the try.
  redirect(target)
}

/**
 * Sets the new session's cookies on the response and deletes any chunk of
 * the old session cookie the new one doesn't overwrite (a session split
 * into name.0, name.1 can be followed by a shorter one). All or nothing:
 * the affected cookies are snapshotted first, and if a write throws they
 * are put back as they were before the error is rethrown, so a failure
 * never leaves half of one session and half of another.
 */
async function setSessionCookies(next: PendingCookie[]) {
  const store = await cookies()
  const names = new Set(next.map((c) => c.name))
  const bases = new Set(next.map((c) => c.name.replace(/\.\d+$/, '')))
  const stale = store
    .getAll()
    .map((c) => c.name)
    .filter((n) => bases.has(n.replace(/\.\d+$/, '')) && !names.has(n))
  const snapshot = new Map<string, string | undefined>()
  for (const name of [...names, ...stale]) {
    snapshot.set(name, store.get(name)?.value)
  }
  try {
    for (const { name, value, options } of next) {
      store.set(name, value, options)
    }
    for (const name of stale) store.delete(name)
  } catch (error) {
    const options = next[0]?.options ?? {}
    for (const [name, value] of snapshot) {
      try {
        if (value === undefined) store.delete(name)
        else store.set(name, value, options)
      } catch {
        // Best effort: the original error below is what gets reported.
      }
    }
    throw error
  }
}
