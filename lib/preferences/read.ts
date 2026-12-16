/**
 * What a read of the profiles row means (#27). Pure, so it is tested apart
 * from the server-only loader (server.ts).
 */
import {
  DEFAULT_PREFERENCES,
  mergePreferences,
  type Preferences,
} from './contract'

export type PreferencesRead =
  /**
   * The row's preferences, or the defaults before the first save. `saved`
   * says which: a default isn't a choice (ThemeSync won't apply it).
   */
  | { status: 'ok'; preferences: Preferences; saved: boolean }
  /** The schema isn't there yet: settings can't be saved. */
  | { status: 'unavailable'; preferences: Preferences }
  /** Signed out, or the read failed: the defaults, for now. */
  | { status: 'error'; preferences: Preferences }

/** PostgREST and Postgres codes for "no such table". */
const MISSING_TABLE = new Set(['PGRST205', '42P01'])

export function preferencesOfRead(
  data: unknown,
  error: { code?: string } | null,
): PreferencesRead {
  if (error) {
    return {
      status: MISSING_TABLE.has(error.code ?? '') ? 'unavailable' : 'error',
      preferences: DEFAULT_PREFERENCES,
    }
  }
  return {
    status: 'ok',
    preferences: mergePreferences(data),
    saved: data !== null && data !== undefined,
  }
}
