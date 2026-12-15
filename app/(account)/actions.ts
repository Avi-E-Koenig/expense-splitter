'use server'

import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import {
  GENERIC_ERROR,
  type AuthErrorLike,
  type FieldErrors,
  checkEmail,
  checkNewPassword,
  resetOutcome,
  signInOutcome,
  signUpOutcome,
  updatePasswordOutcome,
} from '@/lib/auth/forms'
import { landingPath, safeNext, siteOrigin } from '@/lib/auth/redirect'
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
}

const text = (data: FormData, name: string) => {
  const v = data.get(name)
  return typeof v === 'string' ? v : ''
}

/**
 * Where an email link returns to with Supabase's default templates
 * (/auth/v1/verify?…&redirect_to=…). Our templates ignore it, but if batch
 * D is rolled back, the default links still reach the callback. The
 * canonical origin in production, the request's elsewhere (as siteOrigin).
 */
async function callbackUrl() {
  const h = await headers()
  const proto = h.get('x-forwarded-proto') ?? 'http'
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost'
  const origin = siteOrigin(new URL(`${proto}://${host}`), process.env)
  return `${origin}/auth/callback`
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
  redirect(next ? safeNext(next) : await landingPath())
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
  const outcome = resetOutcome(result.error as AuthErrorLike | null)
  return 'sent' in outcome ? { email, sent: true } : { email, ...outcome }
}

/**
 * Sets a new password. The page sends who it showed ("user", "session");
 * if another account (or another session) is signed in by the submit,
 * nothing changes. A guest has no password to set.
 *
 * secure_password_change is on: a session older than Auth's window needs
 * a code. Auth answers reauthentication_needed; we ask it to email one
 * (reauthenticate) and the form comes back with a code field, sent as the
 * nonce on the next submit.
 */
export async function updatePassword(
  _: FormState,
  data: FormData,
): Promise<FormState> {
  const password = text(data, 'password')
  const passwordError = checkNewPassword(password)
  if (passwordError) return { email: '', fields: { password: passwordError } }
  if (password !== text(data, 'confirm')) {
    return {
      email: '',
      fields: { password: 'The two passwords don’t match.' },
    }
  }
  const code = text(data, 'code').trim()

  const result = await call(async (): Promise<FormState> => {
    const supabase = await createActionClient()
    const { data: verified } = await supabase.auth.getClaims()
    const claims = verified?.claims
    if (!claims || claims.is_anonymous) {
      return { email: '', message: SIGN_IN_FIRST }
    }
    if (
      claims.sub !== text(data, 'user') ||
      claims.session_id !== text(data, 'session')
    ) {
      return { email: '', message: ACCOUNT_CHANGED }
    }
    // Ask Auth, not the cookie: the session may have been revoked.
    const { data: user, error: userError } = await supabase.auth.getUser()
    if (userError || user.user?.id !== claims.sub) {
      return outcomeState(
        userError ?? { name: 'AuthSessionMissingError' },
        !!code,
      )
    }
    const { error } = await supabase.auth.updateUser({
      password,
      ...(code ? { nonce: code } : {}),
    })
    if (error?.code === 'reauthentication_needed' && !code) {
      const sent = await supabase.auth.reauthenticate()
      if (sent.error) return outcomeState(sent.error, false)
      return { email: '', reauth: true, message: REAUTH_SENT }
    }
    return outcomeState(error, !!code)
  })
  return result === 'failed' ? { email: '', message: GENERIC_ERROR } : result
}

const SIGN_IN_FIRST = 'Sign in with your account to set a password.'
const ACCOUNT_CHANGED =
  'Who’s signed in here changed since this page opened. Reload it and check the account.'
const REAUTH_SENT =
  'To confirm it’s you, we emailed you a 6-digit code. Enter it below and save again.'

// A failed attempt with a code keeps the code field on screen.
function outcomeState(e: AuthErrorLike | null, reauth: boolean): FormState {
  const outcome = updatePasswordOutcome(e)
  if ('ok' in outcome) return { email: '', done: true }
  return { email: '', ...outcome, ...(reauth ? { reauth: true } : {}) }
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
