/**
 * The categories group settings lists (#14): the predefined nine, then the
 * group's own by name, each with its icon and whether the group can delete
 * it. No Next or React here, so the DB tests run this exact code;
 * queries.ts wraps it for the app.
 *
 * read.ts keeps its own id-and-name read for the expense form: that shape
 * is the form's contract, and this one adds what only settings shows.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

export interface GroupCategory {
  id: string
  name: string
  /** A Lucide name from public.category_icons(). */
  icon: string
  /** The group's own (deletable), not one of the predefined nine. */
  own: boolean
}

export async function readGroupCategories(
  supabase: SupabaseClient,
  groupId: string,
): Promise<GroupCategory[]> {
  // At most 9 + 50 rows (CATEGORY_LIMIT), well under PostgREST's max_rows.
  const { data, error } = await supabase
    .from('categories')
    .select('id,name,icon,group_id')
    // The predefined ones, and this group's (not the user's other
    // groups', which RLS would also show).
    .or(`group_id.is.null,group_id.eq.${groupId}`)
  if (error || !Array.isArray(data))
    throw new Error('Could not load categories')
  const rows = data.map((r: Record<string, unknown>) => {
    if (
      typeof r.id !== 'string' ||
      typeof r.name !== 'string' ||
      typeof r.icon !== 'string'
    ) {
      throw new Error('Unexpected category row')
    }
    return { id: r.id, name: r.name, icon: r.icon, own: r.group_id !== null }
  })
  return rows.sort(
    (a, b) => Number(a.own) - Number(b.own) || a.name.localeCompare(b.name),
  )
}
