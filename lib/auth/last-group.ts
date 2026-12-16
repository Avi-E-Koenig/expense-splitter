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
 * or an ended membership returns no row), else "/". Never throws.
 */
export async function lastGroupPath(): Promise<string> {
  const id = await cookieGroup()
  if (!id) return '/'
  try {
    const supabase = await createReadOnlyClient()
    const { data, error } = await supabase
      .from('groups')
      .select('id')
      .eq('id', id)
      .maybeSingle()
    return !error && data?.id === id ? `/groups/${id}` : '/'
  } catch {
    return '/'
  }
}

/** True when the cookie already names this group: no need to set it. */
export async function isRememberedGroup(id: string): Promise<boolean> {
  return (await cookieGroup()) === id
}
