'use server'

import { cookies } from 'next/headers'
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
import { landingPath, safeNext } from '@/lib/auth/redirect'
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
      options: { captchaToken },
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

  // The email's link comes from our template ({{ .SiteURL }}), so no
  // redirectTo: a reset always lands on /update-password.
  const result = await call(async () => {
    const supabase = await createActionClient()
    return supabase.auth.resetPasswordForEmail(email, { captchaToken })
  })
  if (result === 'failed') return { email, message: GENERIC_ERROR }
  const outcome = resetOutcome(result.error as AuthErrorLike | null)
  return 'sent' in outcome ? { email, sent: true } : { email, ...outcome }
}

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
  const result = await call(async () => {
    const supabase = await createActionClient()
    // Ask Auth, not the cookie: the session may have been revoked.
    const { data: user, error } = await supabase.auth.getUser()
    if (error || !user.user) {
      return { error: error ?? { name: 'AuthSessionMissingError' } }
    }
    return supabase.auth.updateUser({ password })
  })
  if (result === 'failed') return { email: '', message: GENERIC_ERROR }
  const outcome = updatePasswordOutcome(
    result.error ? (result.error as AuthErrorLike) : null,
  )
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
