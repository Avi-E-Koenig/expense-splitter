/**
 * Email links (#17): the OTP types our flows send, and how a link's query
 * is checked before anything touches Supabase.
 */
import type { EmailOtpType } from '@supabase/supabase-js'
import { safeNext } from './redirect'

/** Sign-up confirmation, password reset, email change. Nothing else. */
export const LINK_TYPES = ['signup', 'recovery', 'email_change'] as const
export type LinkType = (typeof LINK_TYPES)[number] & EmailOtpType

const isLinkType = (v: string | null): v is LinkType =>
  (LINK_TYPES as readonly string[]).includes(v ?? '')

// Supabase token hashes: hex, optionally with the "pkce_" prefix.
const TOKEN_HASH = /^(pkce_)?[0-9a-f]{20,128}$/

export type LinkQuery =
  | { kind: 'code'; code: string; next: string }
  | { kind: 'token'; tokenHash: string; type: LinkType; next: string }
  | { kind: 'invalid' }

const ONCE = ['code', 'token_hash', 'type', 'next', 'error'] as const

/**
 * Classifies the callback's query. Invalid: an error from Supabase, a
 * repeated parameter, both a code and a token, an unknown type or a
 * malformed token. `type` is only kept with a token_hash, where verifyOtp
 * proves it; with a code it is ignored.
 */
export function parseLinkQuery(params: URLSearchParams): LinkQuery {
  if (params.has('error')) return { kind: 'invalid' }
  if (ONCE.some((name) => params.getAll(name).length > 1)) {
    return { kind: 'invalid' }
  }
  const code = params.get('code')
  const tokenHash = params.get('token_hash')
  const type = params.get('type')
  const next = safeNext(params.get('next'))
  if (code && tokenHash) return { kind: 'invalid' }
  if (code) return { kind: 'code', code, next }
  if (tokenHash && TOKEN_HASH.test(tokenHash) && isLinkType(type)) {
    return { kind: 'token', tokenHash, type, next }
  }
  return { kind: 'invalid' }
}

/** /auth/confirm's "seen" field when nobody was signed in at render. */
export const NOBODY = 'none'

/** Where a verified link lands: a reset always sets the new password. */
export const landingAfter = (type: LinkType, next: string) =>
  type === 'recovery' ? '/update-password' : next
