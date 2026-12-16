/**
 * Account deletion (#28): the pure rules the page and the action share.
 * The database decides what happens to each group (delete_account_data);
 * this only reads its answers and gates the request.
 */
import { isUuid } from '@/lib/uuid'

/** How recent a sign-in must be to delete the account (Avi, #28). */
export const RECENT_SIGN_IN_SECONDS = 10 * 60
/** A sign-in "in the future" by more than this is not trusted. */
const CLOCK_SKEW_SECONDS = 60

/** What the user types to confirm. */
export const CONFIRM_WORD = 'DELETE'

/**
 * The `amr` methods that count as signing in (GPT round 2 on #115/#114).
 * The SQL check (account_deletion_fresh) has the same list; post-migrate
 * pins it. Checked live on the local stack: password sign-in → password;
 * signup confirmation, magic and recovery links → otp; Google → oauth.
 * `recovery` is accepted on purpose (the same proof of the email address
 * as otp, if Auth labels a reset that way). Excluded: `anonymous` (a
 * converted guest keeps its guest-start entry), and anything unknown.
 */
export const SIGN_IN_METHODS: ReadonlySet<string> = new Set([
  'password',
  'otp',
  'oauth',
  'recovery',
])

/**
 * When the session last signed in, in Unix seconds: the latest `amr`
 * timestamp of a SIGN_IN_METHODS entry in the JWT claims. Supabase keeps
 * it through token refreshes, so unlike `iat` it dates the sign-in itself.
 * Null without one.
 */
export function signedInAt(claims: { amr?: unknown }): number | null {
  if (!Array.isArray(claims.amr)) return null
  let latest: number | null = null
  for (const entry of claims.amr) {
    const e = entry as { method?: unknown; timestamp?: unknown } | null
    if (typeof e?.method !== 'string' || !SIGN_IN_METHODS.has(e.method)) {
      continue
    }
    const t = e.timestamp
    if (typeof t === 'number' && Number.isFinite(t)) {
      latest = latest === null ? t : Math.max(latest, t)
    }
  }
  return latest
}

/** Signed in within RECENT_SIGN_IN_SECONDS of `nowSeconds`. */
export function isRecentSignIn(
  claims: { amr?: unknown },
  nowSeconds: number,
): boolean {
  const at = signedInAt(claims)
  if (at === null) return false
  const age = nowSeconds - at
  return age <= RECENT_SIGN_IN_SECONDS && age >= -CLOCK_SKEW_SECONDS
}

export function isConfirmed(typed: string): boolean {
  return typed.trim() === CONFIRM_WORD
}

/** One owned group and what deleting the account does to it. */
export type AffectedGroup = {
  groupId: string
  name: string
  /** transfer: ownership passes to `successor`; delete: the group goes. */
  outcome: 'transfer' | 'delete'
  successor: string | null
  /** Open balances: shown, since a deleted group takes them with it. */
  unsettled: boolean
}

/**
 * The rows of account_deletion_preview() / delete_account_data(), or null
 * when the answer is off-contract (the page then shows a generic error
 * instead of a wrong consequence).
 */
export function parseAffectedGroups(data: unknown): AffectedGroup[] | null {
  if (!Array.isArray(data)) return null
  const out: AffectedGroup[] = []
  for (const row of data) {
    if (!row || typeof row !== 'object') return null
    const r = row as Record<string, unknown>
    const successor = r.successor_display_name
    if (
      !isUuid(r.group_id) ||
      typeof r.name !== 'string' ||
      typeof r.unsettled !== 'boolean'
    ) {
      return null
    }
    if (r.outcome === 'transfer' && typeof successor === 'string') {
      out.push({
        groupId: r.group_id,
        name: r.name,
        outcome: 'transfer',
        successor,
        unsettled: r.unsettled,
      })
    } else if (r.outcome === 'delete' && successor === null) {
      out.push({
        groupId: r.group_id,
        name: r.name,
        outcome: 'delete',
        successor: null,
        unsettled: r.unsettled,
      })
    } else {
      return null
    }
  }
  return out
}

/** isRecentSignIn against the clock (server code; not for render purity). */
export function isRecentSignInNow(claims: { amr?: unknown }): boolean {
  return isRecentSignIn(claims, Date.now() / 1000)
}

/**
 * What a failed delete_account_data() call means (GPT #4 on #115):
 * - refused: the database or PostgREST answered with an error code, so
 *   the transaction rolled back (or never ran). Nothing changed.
 * - unknown: no code (the response was lost: network, gateway) or a
 *   connection exception (class 08, PGRST001). The commit may have
 *   happened, so the user can't be told "nothing was deleted".
 */
export function rpcFailure(error: {
  code?: unknown
  message?: unknown
}): 'refused' | 'unknown' {
  const code = typeof error.code === 'string' ? error.code : ''
  if (code.startsWith('08') || code === 'PGRST001') return 'unknown'
  if (/^[0-9A-Z]{5}$/.test(code) || /^PGRST\d+$/.test(code)) return 'refused'
  return 'unknown'
}

/** What account_deletion_preview() returns. */
export type DeletionPreview = {
  /** sha256 hex of the plan: sent back with the confirmation. */
  plan: string
  groups: AffectedGroup[]
}

/**
 * account_deletion_preview()'s {plan, groups}, or null off-contract. The
 * plan goes back to delete_account_data, which refuses PLAN_CHANGED if
 * what would happen changed since the user saw it (GPT #3 on #114).
 */
export function parsePreview(data: unknown): DeletionPreview | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const { plan, groups } = data as Record<string, unknown>
  if (typeof plan !== 'string' || !/^[0-9a-f]{64}$/.test(plan)) return null
  const parsed = parseAffectedGroups(groups)
  return parsed ? { plan, groups: parsed } : null
}
