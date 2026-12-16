'use server'

import { redirect } from 'next/navigation'
import { NOBODY, landingAfter, parseLinkQuery } from '@/lib/auth/email-link'
import { PASSWORD_PENDING_URL } from '@/lib/auth/password-pending'
import { createActionClient } from '@/lib/supabase/server'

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
  // Every value, so parseLinkQuery rejects a repeated field.
  const params = new URLSearchParams()
  for (const name of ['token_hash', 'type', 'next']) {
    for (const value of formData.getAll(name)) {
      if (typeof value === 'string' && value) params.append(name, value)
    }
  }
  const link = parseLinkQuery(params)
  const seen = formData.getAll('seen')
  if (link.kind !== 'token' || seen.length !== 1 || typeof seen[0] !== 'string')
    redirect('/sign-in?error=link')

  let outcome: 'ok' | 'saved' | 'changed' | 'failed' = 'failed'
  try {
    const supabase = await createActionClient()
    const { data } = await supabase.auth.getClaims()
    const claims = data?.claims
    if ((claims?.sub ?? NOBODY) !== seen[0]) {
      outcome = 'changed'
    } else {
      const { error } = await supabase.auth.verifyOtp({
        token_hash: link.tokenHash,
        type: link.type,
      })
      outcome = error ? 'failed' : 'ok'
      // A guest saving their demo (#18): the same user, now with an email.
      // If the link was another user's, that session is signed out again:
      // nothing is saved here. Only Auth saying so counts; when it can't
      // answer, the password page checks the session again.
      if (!error && link.type === 'email_change' && claims?.is_anonymous) {
        const { data: found } = await supabase.auth.getUser()
        if (found.user && found.user.id !== seen[0]) {
          await supabase.auth.signOut({ scope: 'local' })
          outcome = 'failed'
        } else {
          outcome = 'saved'
        }
      }
    }
  } catch {
    outcome = 'failed'
  }
  // redirect() throws, so it stays outside the try.
  if (outcome === 'changed') {
    const query = new URLSearchParams({
      token_hash: link.tokenHash,
      type: link.type,
      next: link.next,
      changed: '1',
    })
    redirect(`/auth/confirm?${query}`)
  }
  if (outcome === 'failed') redirect('/sign-in?error=link')
  if (outcome === 'saved') redirect(PASSWORD_PENDING_URL)
  redirect(landingAfter(link.type, link.next))
}
