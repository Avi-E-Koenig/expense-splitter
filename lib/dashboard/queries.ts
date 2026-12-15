/**
 * The dashboard's reads for the app: read.ts with the request's Supabase
 * client (the signed-in user; RLS applies). Server-only: the Next build
 * fails if a client component imports this file.
 *
 * `cache()` dedupes per request, so the layout (group list), the page and
 * generateMetadata share one round of queries.
 */
import 'server-only'
import { cache } from 'react'
import { createReadOnlyClient } from '@/lib/supabase/server'
import { readDashboard, readGroupList } from './read'

export type { Dashboard, GroupListEntry } from './read'

/** The signed-in user's id (verified JWT), or null without a session. */
export const currentUserId = cache(async (): Promise<string | null> => {
  const supabase = await createReadOnlyClient()
  const { data } = await supabase.auth.getClaims()
  const sub = data?.claims?.sub
  return typeof sub === 'string' ? sub : null
})

/** The user's groups, newest first, each with their own net. */
export const loadGroupList = cache(async () => {
  const userId = await currentUserId()
  if (!userId) return []
  return readGroupList(await createReadOnlyClient(), userId)
})

/** One group's dashboard, or null if it doesn't exist for this user. */
export const loadDashboard = cache(async (groupId: string) => {
  const userId = await currentUserId()
  if (!userId) return null
  return readDashboard(await createReadOnlyClient(), groupId, userId)
})
