'use server'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import {
  GENERIC_ERROR,
  type AuthErrorLike,
  type FieldErrors,
  checkEmail,
  checkNewPassword,
  guestSaveOutcome,
  isRetryable,
  isSessionGone,
  resetOutcome,
  signInOutcome,
  signUpOutcome,
  updatePasswordOutcome,
} from '@/lib/auth/forms'
import { callbackUrl } from '@/lib/auth/callback-url'
import {
  EMAIL_FLOW_COOKIE,
  EMAIL_FLOW_MAX_AGE,
  EMAIL_FLOW_PATH,
  fixedVerifierOf,
  sealEmailFlow,
} from '@/lib/auth/email-flow'
import { passwordPending } from '@/lib/auth/password-pending'
import { accountDestination, landingPath, safeNext } from '@/lib/auth/redirect'
import { authFlowSecretOf } from '@/lib/deploy-env'
import { serverCookieOptions } from '@/lib/supabase/cookie-options'
import { createActionClient } from '@/lib/supabase/server'

/**
 * What a form shows after a submit. `email` comes back so the field keeps
 * it (React resets a form after its action); a password never does.
 */
export type FormState = {
  email: string
  message?: string
  fields?: FieldErrors
  /** Sign-up, reset: the email went out (or seems to, see forms.ts). */
  sent?: boolean
  /** New password: saved. */
  done?: boolean
  /** New password: Auth wants a reauthentication code (emailed). */
  reauth?: boolean
  /** New password: a code was just emailed (the resend button waits). */
  codeSent?: boolean
  /** New password: the account or session shown is gone; the form clears. */
  ended?: boolean
}

const text = (data: FormData, name: string) => {
  const v = data.get(name)
  return typeof v === 'string' ? v : ''
}

const NO_CAPTCHA = 'Wait for the human check to finish, then try again.'

// supabase-js returns errors rather than throwing, but cookie writes and
// a broken config can throw: those become the generic message.
async function call<T>(run: () => Promise<T>): Promise<T | 'failed'> {
  try {
    return await run()
  } catch {
    return 'failed'
  }
}

/**
 * After Auth accepted an email PKCE flow (a sign-up, a reset, a guest's
 * email save), records it for /auth/callback (email-flow.ts): a record
 * under AUTH_FLOW_SECRET covering the fixed verifier supabase-js just
 * wrote. The callback's generic ?code= exchange runs only when it opens,
 * so a verifier put into the fixed cookie by anyone else (a Google one,
 * #133) is never spent there. Without the secret or a verifier nothing
 * is set, and the callback exchanges nothing: our templates link with a
 * token_hash, so a ?code= link only comes from Supabase's default ones.
 * Best effort: the email is already out, so a failure here only costs
 * that fallback.
 */
async function recordEmailFlow() {
  try {
    const secret = authFlowSecretOf(process.env)
    if (!secret) return
    const store = await cookies()
    const verifier = fixedVerifierOf(store.getAll())
    if (!verifier) return
    store.set(EMAIL_FLOW_COOKIE, sealEmailFlow(verifier, secret), {
      httpOnly: true,
      sameSite: 'lax',
      secure: serverCookieOptions(process.env).secure,
      path: EMAIL_FLOW_PATH,
      maxAge: EMAIL_FLOW_MAX_AGE,
    })
  } catch {}
}

export async function signUp(_: FormState, data: FormData): Promise<FormState> {
  const raw = text(data, 'email')
  const checked = checkEmail(raw)
  const passwordError = checkNewPassword(text(data, 'password'))
  if ('error' in checked || passwordError) {
    return {
      email: raw,
      fields: {
        email: 'error' in checked ? checked.error : undefined,
        password: passwordError ?? undefined,
      },
    }
  }
  const { email } = checked
  const captchaToken = text(data, 'captcha_token')
  if (!captchaToken) return { email, message: NO_CAPTCHA }

  const result = await call(async () => {
    const supabase = await createActionClient()
    return supabase.auth.signUp({
      email,
      password: text(data, 'password'),
      options: { captchaToken, emailRedirectTo: await callbackUrl() },
    })
  })
  if (result === 'failed') return { email, message: GENERIC_ERROR }
  if (!result.error) await recordEmailFlow()
  const outcome = signUpOutcome(result.error as AuthErrorLike | null)
  return 'sent' in outcome ? { email, sent: true } : { email, ...outcome }
}

export async function signIn(_: FormState, data: FormData): Promise<FormState> {
  const email = text(data, 'email').trim()
  const password = text(data, 'password')
  if (!email || !password) {
    return {
      email,
      fields: {
        email: email ? undefined : 'Enter your email.',
        password: password ? undefined : 'Enter your password.',
      },
    }
  }
  const captchaToken = text(data, 'captcha_token')
  if (!captchaToken) return { email, message: NO_CAPTCHA }

  const result = await call(async () => {
    const supabase = await createActionClient()
    return supabase.auth.signInWithPassword({
      email,
      password,
      options: { captchaToken },
    })
  })
  if (result === 'failed') return { email, message: GENERIC_ERROR }
  const outcome = signInOutcome(result.error as AuthErrorLike | null)
  if (!('ok' in outcome)) return { email, ...outcome }
  // redirect() throws, so it runs after the try in call().
  const next = text(data, 'next')
  redirect(
    next ? await accountDestination(safeNext(next)) : await landingPath(),
  )
}

export async function requestReset(
  _: FormState,
  data: FormData,
): Promise<FormState> {
  const raw = text(data, 'email')
  const checked = checkEmail(raw)
  if ('error' in checked)
    return { email: raw, fields: { email: checked.error } }
  const { email } = checked
  const captchaToken = text(data, 'captcha_token')
  if (!captchaToken) return { email, message: NO_CAPTCHA }

  // Our template links to {{ .SiteURL }}; redirectTo serves the default
  // one (rollback). Either way a reset lands on /update-password.
  const result = await call(async () => {
    const supabase = await createActionClient()
    return supabase.auth.resetPasswordForEmail(email, {
      captchaToken,
      redirectTo: await callbackUrl(),
    })
  })
  if (result === 'failed') return { email, message: GENERIC_ERROR }
  if (!result.error) await recordEmailFlow()
  const outcome = resetOutcome(result.error as AuthErrorLike | null)
  return 'sent' in outcome ? { email, sent: true } : { email, ...outcome }
}

/**
 * A guest saves their demo as an account (#18): the anonymous user gains
 * an email, so the id, and everything under it, stays. Auth emails a
 * link (email_change) to the address; nothing changes until it's opened.
 * password_pending rides in the same write: once the link is opened, the
 * proxy keeps the account on /update-password until a password is set
 * (D6). The page sends the guest it showed ("user"): if anyone else is
 * signed in by the submit, nothing is asked. getUser, not the claims:
 * this changes the account (docs/auth.md).
 */
export async function saveGuest(
  _: FormState,
  data: FormData,
): Promise<FormState> {
  const raw = text(data, 'email')
  const checked = checkEmail(raw)
  if ('error' in checked)
    return { email: raw, fields: { email: checked.error } }
  const { email } = checked

  const result = await call(async (): Promise<FormState> => {
    const supabase = await createActionClient()
    const { data: found, error: userError } = await supabase.auth.getUser()
    if (userError) return { email, ...guestSaveOutcome(userError) }
    const user = found.user
    if (!user?.is_anonymous) {
      return { email, ended: true, message: ALREADY_ACCOUNT }
    }
    if (user.id !== text(data, 'user')) {
      return { email, ended: true, message: ACCOUNT_CHANGED }
    }
    const { error } = await supabase.auth.updateUser(
      { email, data: { password_pending: true } },
      { emailRedirectTo: await callbackUrl() },
    )
    if (!error) await recordEmailFlow()
    const outcome = guestSaveOutcome(error as AuthErrorLike | null)
    return 'sent' in outcome ? { email, sent: true } : { email, ...outcome }
  })
  return result === 'failed' ? { email, message: GENERIC_ERROR } : result
}

const ALREADY_ACCOUNT =
  'You’re already signed in to an account here. Reload the page.'

/**
 * Sets a new password. The page sends who it showed ("user", "session");
 * if another account (or another session) is signed in by the submit,
 * nothing changes and the form clears. A guest has no password to set.
 *
 * secure_password_change is on: a session older than Auth's window needs
 * a code. Auth answers reauthentication_needed; we ask it to email one
 * (reauthenticate) and the form comes back with a code field ("step":
 * reauth), sent as the nonce on the next submit. The step stays through
 * any recoverable failure (a wrong or expired code, a weak password, a
 * network error). The "Send a new code" button submits intent=resend;
 * Auth rate-limits code emails per user.
 */
export async function updatePassword(
  _: FormState,
  data: FormData,
): Promise<FormState> {
  const step = text(data, 'step') === 'reauth'
  // Keeps the code field on screen after a recoverable failure.
  const keep = (state: FormState): FormState =>
    step && !state.done && !state.ended ? { ...state, reauth: true } : state

  if (text(data, 'intent') === 'resend') {
    const result = await call(async (): Promise<FormState> => {
      const bound = await boundClient(data)
      if ('state' in bound) return bound.state
      const { error } = await bound.supabase.auth.reauthenticate()
      if (error?.code === 'over_email_send_rate_limit') {
        return { email: '', message: CODE_TOO_SOON }
      }
      if (error) return outcomeState(error)
      return { email: '', codeSent: true, message: REAUTH_RESENT }
    })
    return keep(
      result === 'failed' ? { email: '', message: GENERIC_ERROR } : result,
    )
  }

  const password = text(data, 'password')
  const passwordError = checkNewPassword(password)
  if (passwordError) {
    return keep({ email: '', fields: { password: passwordError } })
  }
  if (password !== text(data, 'confirm')) {
    return keep({
      email: '',
      fields: { password: 'The two passwords don’t match.' },
    })
  }
  const code = text(data, 'code').trim()
  if (step && !code) {
    return keep({
      email: '',
      fields: { code: 'Enter the code from the email.' },
    })
  }

  const result = await call(async (): Promise<FormState> => {
    const bound = await boundClient(data)
    if ('state' in bound) return bound.state
    const { supabase, claims } = bound
    // A converted guest (#18, D6): the flag clears in the same write.
    const pending = passwordPending(claims)
    const { error } = await supabase.auth.updateUser({
      password,
      ...(code ? { nonce: code } : {}),
      ...(pending ? { data: { password_pending: null } } : {}),
    })
    // The proxy reads the flag from the JWT: a new one ends the redirect
    // to this page now, not when the token expires. Saved either way.
    if (!error && pending) await supabase.auth.refreshSession()
    if (error?.code === 'reauthentication_needed' && !code) {
      const sent = await supabase.auth.reauthenticate()
      if (sent.error) return outcomeState(sent.error)
      return { email: '', reauth: true, codeSent: true, message: REAUTH_SENT }
    }
    return outcomeState(error)
  })
  return keep(
    result === 'failed' ? { email: '', message: GENERIC_ERROR } : result,
  )
}

/**
 * The action client, if the account and session the page showed are still
 * the ones signed in (checked against the verified claims, then Auth).
 * Otherwise a state that ends the form.
 */
async function boundClient(
  data: FormData,
): Promise<{ supabase: ActionClient; claims: Claims } | { state: FormState }> {
  const supabase = await createActionClient()
  const { data: verified, error: claimsError } = await supabase.auth.getClaims()
  // Auth unreachable: keep the form for a retry; nothing is authorised.
  if (claimsError && isRetryable(claimsError)) {
    return { state: outcomeState(claimsError) }
  }
  const claims = verified?.claims
  if (!claims || claims.is_anonymous) {
    return { state: { email: '', ended: true, message: SIGN_IN_FIRST } }
  }
  if (
    claims.sub !== text(data, 'user') ||
    claims.session_id !== text(data, 'session')
  ) {
    return { state: { email: '', ended: true, message: ACCOUNT_CHANGED } }
  }
  // Ask Auth, not the cookie: the session may have been revoked. Only a
  // session that is gone (or another user answering) ends the form; an
  // outage or a rate limit is worth retrying, so the code step stays.
  const { data: user, error } = await supabase.auth.getUser()
  if (error && !isSessionGone(error)) return { state: outcomeState(error) }
  if (error || user.user?.id !== claims.sub) {
    const gone = outcomeState(error ?? { name: 'AuthSessionMissingError' })
    return { state: { ...gone, ended: true } }
  }
  return { supabase, claims }
}

type ActionClient = Awaited<ReturnType<typeof createActionClient>>
type Claims = NonNullable<
  Awaited<ReturnType<ActionClient['auth']['getClaims']>>['data']
>['claims']

const SIGN_IN_FIRST = 'Sign in with your account to set a password.'
const ACCOUNT_CHANGED =
  'Who’s signed in here changed since this page opened. Reload it and check the account.'
const REAUTH_SENT =
  'To confirm it’s you, we emailed you a 6-digit code. Enter it below and save again.'
const REAUTH_RESENT = 'We emailed you a new code. Only the newest one works.'
const CODE_TOO_SOON =
  'A code was sent moments ago. Wait a minute before asking for another.'

function outcomeState(e: AuthErrorLike | null): FormState {
  const outcome = updatePasswordOutcome(e)
  return 'ok' in outcome ? { email: '', done: true } : { email: '', ...outcome }
}

/**
 * Signs out this browser only (scope "local"); other devices stay signed
 * in. When Auth can't be reached, the session cookies are cleared anyway.
 */
export async function signOut() {
  const result = await call(async () => {
    const supabase = await createActionClient()
    return supabase.auth.signOut({ scope: 'local' })
  })
  if (result === 'failed' || result.error) {
    const store = await cookies()
    for (const { name } of store.getAll()) {
      if (name.startsWith('sb-')) store.delete(name)
    }
  }
  redirect('/')
}
