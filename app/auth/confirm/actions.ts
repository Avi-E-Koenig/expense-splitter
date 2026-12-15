'use server'

import { redirect } from 'next/navigation'
import { landingAfter, parseLinkQuery } from '@/lib/auth/email-link'
import { createActionClient } from '@/lib/supabase/server'

/**
 * The confirm button's POST: verifies the email link's token and signs in
 * with it. Next only runs a Server Action for a same-origin POST (it checks
 * Origin against Host), so a forged cross-site form can't trigger this.
 */
export async function confirmEmailLink(formData: FormData) {
  const params = new URLSearchParams()
  for (const name of ['token_hash', 'type', 'next']) {
    const value = formData.get(name)
    if (typeof value === 'string' && value) params.set(name, value)
  }
  const link = parseLinkQuery(params)
  if (link.kind !== 'token') redirect('/sign-in?error=link')

  let ok = false
  try {
    const supabase = await createActionClient()
    const { error } = await supabase.auth.verifyOtp({
      token_hash: link.tokenHash,
      type: link.type,
    })
    ok = !error
  } catch {
    ok = false
  }
  // redirect() throws, so it stays outside the try.
  if (!ok) redirect('/sign-in?error=link')
  redirect(landingAfter(link.type, link.next))
}
