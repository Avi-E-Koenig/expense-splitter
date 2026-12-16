/**
 * A cache for Intl formatters that can't grow without bound. A request's
 * locale comes from its Accept-Language header (#27), so the locales a
 * long-lived server sees are open-ended: the app's own locales are kept for
 * good, any other locale only in a small least-recently-used set.
 */
import { KNOWN_LOCALES } from '@/lib/preferences/contract'

/** How many entries for locales outside KNOWN_LOCALES are kept. */
export const OTHER_LOCALE_ENTRIES = 64

export function formatterCache<V>(limit = OTHER_LOCALE_ENTRIES) {
  const known = new Map<string, V>()
  const other = new Map<string, V>()
  return {
    get(locale: string | undefined, key: string, make: () => V): V {
      const full = `${locale ?? ''}|${key}`
      if (locale === undefined || KNOWN_LOCALES.has(locale)) {
        let v = known.get(full)
        if (v === undefined) known.set(full, (v = make()))
        return v
      }
      let v = other.get(full)
      if (v !== undefined) {
        // Most recently used goes last; the first entry is the oldest.
        other.delete(full)
      } else {
        v = make()
        if (other.size >= limit) other.delete(other.keys().next().value!)
      }
      other.set(full, v)
      return v
    },
    /** For tests. */
    get size() {
      return { known: known.size, other: other.size }
    },
  }
}
