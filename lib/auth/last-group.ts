import { cookies } from 'next/headers'
import { createReadOnlyClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/uuid'

/**
 * This device's last-visited group (#51): an httpOnly cookie holding a
 * group id, set by POST /api/last-group when a group page renders. Per
 * device, not per account (Avi, 2026-12-16): no schema. It's only a hint:
 * where a sign-in lands is decided by RLS at sign-in time.
 */
export const LAST_GROUP_COOKIE = 'last_group'

/** 180 days, renewed on every group visit. */
export const LAST_GROUP_MAX_AGE = 60 * 60 * 24 * 180

async function cookieGroup(): Promise<string | null> {
  const value = (await cookies()).get(LAST_GROUP_COOKIE)?.value
  return isUuid(value) ? value : null
}

/**
 * `/groups/<id>` when the cookie names a group the signed-in user can
 * still see (RLS shows a group only to an active member: a deleted group
 * or an ended membership returns no row), else null. Never throws.
 */
export async function lastGroupPath(): Promise<string | null> {
  const id = await cookieGroup()
  if (!id) return null
  try {
    const supabase = await createReadOnlyClient()
    const { data, error } = await supabase
      .from('groups')
      .select('id')
      .eq('id', id)
      .maybeSingle()
    return !error && data?.id === id ? `/groups/${id}` : null
  } catch {
    return null
  }
}

/**
 * Where an account's home (/groups, #130) and a sign-in with no `next`
 * land: this device's last-visited group while the user can still see it,
 * else the sidebar's first group (newest first, as sortGroups orders it),
 * else the new-group form. Never throws.
 *
 * It reads the groups without claiming email invites (#19) on purpose: the
 * page it sends the user to claims them, and its sidebar then says "You
 * were added to …". Claiming here would use up that one-time answer on a
 * redirect nobody sees.
 */
export async function groupsHome(): Promise<string> {
  const last = await lastGroupPath()
  if (last) return last
  try {
    const supabase = await createReadOnlyClient()
    const { data, error } = await supabase
      .from('groups')
      .select('id')
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .limit(1)
    const first = !error && Array.isArray(data) ? data[0]?.id : undefined
    return isUuid(first) ? `/groups/${first}` : NEW_GROUP_PATH
  } catch {
    return NEW_GROUP_PATH
  }
}

export const NEW_GROUP_PATH = '/groups/new'
