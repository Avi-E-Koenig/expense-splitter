'use server'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { callbackUrl } from '@/lib/auth/callback-url'
import { GENERIC_ERROR } from '@/lib/auth/forms'
import {
  GOOGLE_FLOW_COOKIE,
  GOOGLE_FLOW_MAX_AGE,
  GOOGLE_FLOW_PATH,
  type GoogleFlow,
  isFlowId,
  isGoogleStartUrl,
  legacyVerifierName,
  sealGoogleFlow,
  verifierCookieOf,
} from '@/lib/auth/google-flow'
import { landingPath, safeNext } from '@/lib/auth/redirect'
import { authFlowSecretOf, supabasePublicConfig } from '@/lib/deploy-env'
import { GOOGLE_SIGN_IN_LIVE } from '@/lib/features'
import { serverCookieOptions } from '@/lib/supabase/cookie-options'
import { createActionClient } from '@/lib/supabase/server'

/** What the Google button shows after a press that didn't leave. */
export type GoogleState = { message?: string; ended?: boolean }

const text = (data: FormData, name: string) => {
  const v = data.get(name)
  return typeof v === 'string' ? v : ''
}

const NOT_LIVE = 'Google sign-in isn’t available yet.'
const ALREADY_ACCOUNT =
  'You’re already signed in to an account here. Reload the page.'
const GUEST_CHANGED =
  'Who’s signed in here changed since this page opened. Reload it and check the account.'

type Jar = { name: string; value: string }[]

/** @supabase/ssr's cookie lifetime (400 days), for a restored verifier. */
const VERIFIER_MAX_AGE = 400 * 24 * 60 * 60

/**
 * Records the round trip for /auth/callback, signed with AUTH_FLOW_SECRET
 * and covering the flow's verifier (google-flow.ts), then leaves for
 * Google. Only after Auth gave a start URL we recognise and the verifier
 * was written: otherwise no cookie and a message.
 *
 * supabase-js also mirrors the new verifier into the fixed
 * <key>-code-verifier cookie, which an exchange without a flow id reads.
 * The callback's generic ?code= path is such an exchange, and it runs no
 * guest checks, so the Google verifier must never be there: the fixed
 * cookie goes back to what it was before this action (`before`).
 */
async function leaveFor(
  url: string,
  flow: GoogleFlow,
  secret: string,
  before: Jar,
): Promise<GoogleState> {
  const store = await cookies()
  // The verifier supabase-js just wrote through this store.
  const verifier = verifierCookieOf(store.getAll(), flow.flow)
  if (!verifier) return { message: GENERIC_ERROR }
  const legacy = legacyVerifierName(verifier.name, flow.flow)
  const prior = before.find((c) => c.name === legacy)
  const base = serverCookieOptions(process.env)
  if (prior) {
    store.set(legacy, prior.value, {
      path: base.path,
      sameSite: base.sameSite,
      secure: base.secure,
      maxAge: VERIFIER_MAX_AGE,
    })
  } else {
    store.set(legacy, '', { path: '/', maxAge: 0 })
  }
  store.set(GOOGLE_FLOW_COOKIE, sealGoogleFlow(flow, verifier.value, secret), {
    httpOnly: true,
    sameSite: 'lax',
    secure: base.secure,
    path: GOOGLE_FLOW_PATH,
    maxAge: GOOGLE_FLOW_MAX_AGE,
  })
  redirect(url)
}

/** The cookies before Auth is called (a copy: the store changes). */
const snapshot = async (): Promise<Jar> =>
  (await cookies()).getAll().map(({ name, value }) => ({ name, value }))

/**
 * "Continue with Google" on /sign-in and /sign-up: signInWithOAuth, PKCE
 * (the verifier cookie is written here; the callback exchanges the code).
 * A POST, so a cross-site page can't start a sign-in. No CAPTCHA: Auth
 * doesn't ask for one on OAuth, and Google's own checks stand in.
 */
export async function continueWithGoogle(
  _: GoogleState,
  data: FormData,
): Promise<GoogleState> {
  if (!GOOGLE_SIGN_IN_LIVE) return { message: NOT_LIVE }
  // No secret, no way to sign the record: nothing is started.
  const secret = authFlowSecretOf(process.env)
  if (!secret) return { message: GENERIC_ERROR }
  const rawNext = text(data, 'next')
  const before = await snapshot()
  let start: { url: string; flow: string } | null = null
  try {
    const supabase = await createActionClient()
    const { data: started, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: await callbackUrl(), skipBrowserRedirect: true },
    })
    const { url: supabaseUrl } = supabasePublicConfig(process.env)
    if (
      !error &&
      isGoogleStartUrl(started?.url, 'sign-in', supabaseUrl) &&
      isFlowId(started.flowId)
    )
      start = { url: started.url, flow: started.flowId }
  } catch {
    // A broken config or cookie write: the same generic message.
  }
  if (!start) return { message: GENERIC_ERROR }
  // Without a next, "/": landingPath() can't see the account's groups
  // before it's signed in. redirect() throws, so this is outside the try.
  return leaveFor(
    start.url,
    { mode: 'sign-in', next: safeNext(rawNext), flow: start.flow },
    secret,
    before,
  )
}

/**
 * "Save with Google" for a guest: linkIdentity adds Google to the guest's
 * own user, so the id and everything under it stay. getUser, not claims:
 * this converts the account (docs/auth.md). The page sends the guest it
 * showed ("user"); anyone else signed in by now gets nothing started.
 * The callback checks the guest again before keeping the new session.
 */
export async function saveGuestWithGoogle(
  _: GoogleState,
  data: FormData,
): Promise<GoogleState> {
  if (!GOOGLE_SIGN_IN_LIVE) return { message: NOT_LIVE }
  const secret = authFlowSecretOf(process.env)
  if (!secret) return { message: GENERIC_ERROR }
  const before = await snapshot()
  let start: { url: string; guest: string; flow: string } | GoogleState = {
    message: GENERIC_ERROR,
  }
  try {
    const supabase = await createActionClient()
    const { data: found, error: userError } = await supabase.auth.getUser()
    const user = found?.user
    if (userError || !user) {
      start = { message: GENERIC_ERROR }
    } else if (!user.is_anonymous) {
      start = { message: ALREADY_ACCOUNT, ended: true }
    } else if (user.id !== text(data, 'user')) {
      start = { message: GUEST_CHANGED, ended: true }
    } else {
      const { data: started, error } = await supabase.auth.linkIdentity({
        provider: 'google',
        options: { redirectTo: await callbackUrl() },
      })
      const { url: supabaseUrl } = supabasePublicConfig(process.env)
      if (
        !error &&
        isGoogleStartUrl(started?.url, 'link', supabaseUrl) &&
        isFlowId(started.flowId)
      )
        start = { url: started.url, guest: user.id, flow: started.flowId }
    }
  } catch {
    start = { message: GENERIC_ERROR }
  }
  if (!('url' in start)) return start
  return leaveFor(
    start.url,
    {
      mode: 'link',
      guest: start.guest,
      // The guest's last group: the same user, so it's still theirs after.
      next: await landingPath(),
      flow: start.flow,
    },
    secret,
    before,
  )
}
