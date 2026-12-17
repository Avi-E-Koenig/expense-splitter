/**
 * The /groups loaders: queries.ts's implementation, kept free of
 * `import 'server-only'` (which only Next resolves) so the unit tests can
 * import it. The app imports queries.ts, never this file.
 */
import { cache } from 'react'
import { parseFxPair } from '@/lib/fx/quote'
import type { ClaimedLink } from '@/lib/groups/member-email'
import type { CurrencyCode } from '@/lib/money/currencies'
import { smallBalanceThreshold } from '@/lib/settlements/suggest'
import { createReadOnlyClient } from '@/lib/supabase/server'
import { readGroupCategories } from './categories'
import { readDashboard, readGroupList } from './read'

export type { Dashboard, GroupListEntry } from './read'
export type { GroupCategory } from './categories'

/** The verified JWT's claims, or null without a session. */
const currentClaims = cache(async () => {
  const supabase = await createReadOnlyClient()
  const { data } = await supabase.auth.getClaims()
  return data?.claims ?? null
})

/** The signed-in user's id (verified JWT), or null without a session. */
export const currentUserId = cache(async (): Promise<string | null> => {
  const sub = (await currentClaims())?.sub
  return typeof sub === 'string' ? sub : null
})

/**
 * Whether the session is a guest's (#19: guests can't add members by
 * email). Only decides which UI to show: the RPCs refuse a guest's email
 * themselves (ANONYMOUS_USER), from the database's own record.
 */
export const isGuest = cache(
  async () => (await currentClaims())?.is_anonymous === true,
)

/**
 * Links the signed-in user to the member rows that carry their verified
 * email (#19, docs/members-email.md): the groups they were just added to,
 * for the sidebar's notice. Once per request (cache()), and awaited by
 * every loader below before it reads, so whichever renders first (the
 * layout's sidebar or the page) already sees a group the user was just
 * added to: a direct link to it, or to its settings, never 404s.
 *
 * Never throws: a failed claim leaves the page as it was, and the next
 * request claims again (the RPC is idempotent by state).
 */
export const claimMemberLinks = cache(async (): Promise<ClaimedLink[]> => {
  if (!(await currentUserId())) return []
  try {
    const { data, error } = await (
      await createReadOnlyClient()
    ).rpc('claim_member_links')
    if (error) throw new Error(error.message)
    if (!Array.isArray(data) || !data.every(isClaimedLink)) {
      throw new Error('unexpected result')
    }
    return data
  } catch (error) {
    console.error(
      'claim_member_links failed:',
      error instanceof Error ? error.message : 'unknown error',
    )
    return []
  }
})

function isClaimedLink(value: unknown): value is ClaimedLink {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    typeof v.group_id === 'string' &&
    typeof v.group_name === 'string' &&
    typeof v.member_id === 'string'
  )
}

/** The user's groups, newest first, each with their own net. */
export const loadGroupList = cache(async () => {
  await claimMemberLinks()
  const userId = await currentUserId()
  if (!userId) return []
  return readGroupList(await createReadOnlyClient(), userId)
})

/** One group's dashboard, or null if it doesn't exist for this user. */
export const loadDashboard = cache(async (groupId: string) => {
  await claimMemberLinks()
  const userId = await currentUserId()
  if (!userId) return null
  return readDashboard(await createReadOnlyClient(), groupId, userId)
})

/** A group's categories for its settings (#14): predefined, then its own. */
export const loadGroupCategories = cache(async (groupId: string) => {
  await claimMemberLinks()
  return readGroupCategories(await createReadOnlyClient(), groupId)
})

/**
 * Whether the signed-in user owns this group (#16): groups.owner_id,
 * through RLS, compared here on the server with the verified user id. Only
 * decides which UI to show; every write RPC checks ownership itself.
 */
export const isGroupOwner = cache(async (groupId: string) => {
  await claimMemberLinks()
  const userId = await currentUserId()
  if (!userId) return false
  const { data, error } = await (
    await createReadOnlyClient()
  )
    .from('groups')
    .select('owner_id')
    .eq('id', groupId)
    .maybeSingle()
  return !error && data?.owner_id === userId
})

/**
 * The settle-up suggestions' small-balance threshold for a group in
 * `currency` (#123, docs/fx.md §7 story 110), judged fresh or not at this
 * request's time. A USD group needs no rate. Otherwise it reads
 * fx_pair('USD', currency) as the signed-in user; a failed or malformed
 * read counts as no rate, so every balance shows. Never throws: the
 * threshold is display only.
 */
export const loadSmallBalanceThreshold = cache(
  async (currency: CurrencyCode): Promise<bigint | null> => {
    const now = new Date()
    if (currency === 'USD') return smallBalanceThreshold(currency, null, now)
    try {
      const { data, error } = await (
        await createReadOnlyClient()
      ).rpc('fx_pair', { p_from: 'USD', p_to: currency })
      if (error) return null
      return smallBalanceThreshold(currency, parseFxPair(data), now)
    } catch {
      return null
    }
  },
)
