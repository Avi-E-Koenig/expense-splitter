import sample from '@/data/sample-groups.json'
import { isUuid } from '@/lib/uuid'

/**
 * The sample groups' ids in file order: the order seed_guest() returns a
 * guest's groups in (Trip to Japan first). The seed migration holds the
 * same file verbatim, and the DB tests check the two match.
 */
export const SAMPLE_ORDER: readonly string[] = sample.groups.map((g) => g.id)

type SeededGroup = { id: unknown; sample_id: unknown }

/**
 * The group a guest lands on: their first seeded group in sample order,
 * or null when they have none. Rows that aren't from the sample, or whose
 * id isn't a UUID, are ignored.
 */
export function firstSampleGroup(groups: readonly SeededGroup[]) {
  let best: { id: string; rank: number } | null = null
  for (const g of groups) {
    if (!isUuid(g.id) || typeof g.sample_id !== 'string') continue
    const rank = SAMPLE_ORDER.indexOf(g.sample_id)
    if (rank >= 0 && (!best || rank < best.rank)) best = { id: g.id, rank }
  }
  return best?.id ?? null
}
