'use server'

import { redirect } from 'next/navigation'
import { NOBODY, landingAfter, parseLinkQuery } from '@/lib/auth/email-link'
import { isRetryable } from '@/lib/auth/forms'
import { PASSWORD_PENDING_URL } from '@/lib/auth/password-pending'
import { accountDestination } from '@/lib/auth/redirect'
import { createActionClient, createDetachedClient } from '@/lib/supabase/server'

/**
 * The confirm button's POST: verifies the email link's token and signs in
 * with it. Next only runs a Server Action for a same-origin POST (it checks
 * Origin against Host), so a forged cross-site form can't trigger this.
 *
 * The page said what continuing replaces (an account, a guest or nobody,
 * sent back as "seen"). If someone else is signed in by now, nothing is
 * verified: the page renders again, saying so, for a fresh decision.
 */
export async function confirmEmailLink(formData: FormData) {
  // Each field at most once, as a string: a repeat (even an empty one) or
  // a file is rejected before anything is read.
  const params = new URLSearchParams()
  for (const name of ['token_hash', 'type', 'next', 'seen']) {
    const values = formData.getAll(name)
    if (values.length > 1 || values.some((v) => typeof v !== 'string'))
      redirect('/sign-in?error=link')
    const [value] = values as string[]
    if (value && name !== 'seen') params.set(name, value)
  }
  const link = parseLinkQuery(params)
  const seen = formData.get('seen')
  if (link.kind !== 'token' || typeof seen !== 'string' || !seen)
    redirect('/sign-in?error=link')

  let outcome:
    'ok' | 'saved' | 'unfinished' | 'changed' | 'unchecked' | 'failed' =
    'failed'
  try {
    const supabase = await createActionClient()
    const { data, error: claimsError } = await supabase.auth.getClaims()
    const claims = data?.claims
    if (claimsError && isRetryable(claimsError)) {
      // Auth can't say who's signed in: a guest's session may be there.
      // Verifying now could replace it, so nothing is, and the cookies
      // stay as they are. (A session Auth rejects is no one, as before.)
      outcome = 'unchecked'
    } else if ((claims?.sub ?? NOBODY) !== seen) {
      outcome = 'changed'
    } else if (link.type === 'email_change' && claims?.is_anonymous) {
      outcome = await saveGuest(supabase, link.tokenHash, seen)
    } else {
      const { error } = await supabase.auth.verifyOtp({
        token_hash: link.tokenHash,
        type: link.type,
      })
      outcome = error ? 'failed' : 'ok'
    }
  } catch {
    outcome = 'failed'
  }
  // redirect() throws, so it stays outside the try.
  if (outcome === 'changed' || outcome === 'unchecked') {
    const query = new URLSearchParams({
      token_hash: link.tokenHash,
      type: link.type,
      next: link.next,
      [outcome]: '1',
    })
    redirect(`/auth/confirm?${query}`)
  }
  if (outcome === 'failed') redirect('/sign-in?error=link')
  if (outcome === 'saved') redirect(PASSWORD_PENDING_URL)
  if (outcome === 'unfinished') redirect('/sign-in?error=unfinished')
  // Verified: the session is now the link's account, never a guest (a
  // guest's own email change ends at 'saved' above).
  redirect(await accountDestination(landingAfter(link.type, link.next)))
}

/**
 * A guest saving their demo (#18). The link is verified on a detached
 * client, so no cookie is written until the session is checked: it must
 * be the guest the page showed, no longer anonymous. Anything else keeps
 * the guest's own session (an anonymous guest couldn't sign back in), and
 * a session issued to someone else is revoked. Only a committed session
 * counts as saved.
 */
async function saveGuest(
  supabase: Awaited<ReturnType<typeof createActionClient>>,
  tokenHash: string,
  guest: string,
): Promise<'saved' | 'unfinished' | 'failed'> {
  const detached = createDetachedClient()
  const { data, error } = await detached.auth.verifyOtp({
    token_hash: tokenHash,
    type: 'email_change',
  })
  const session = data?.session
  if (error || !session || !data.user) return 'failed'
  // is_anonymous must be present and false: a missing flag isn't proof.
  if (data.user.id !== guest || data.user.is_anonymous !== false) {
    await detached.auth.admin.signOut(session.access_token, 'local')
    return 'failed'
  }
  const committed = await supabase.auth.setSession({
    access_token: session.access_token,
    refresh_token: session.refresh_token,
  })
  return committed.error ? 'unfinished' : 'saved'
}
