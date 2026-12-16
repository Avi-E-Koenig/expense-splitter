/**
 * Preferences (#27): the profile's shape, its defaults, and how the app
 * reads and writes it. The table and set_preferences (SECURITY DEFINER,
 * the caller's own row) are L1's migration
 * (docs/preferences.md); until it lands, reads fall back to the defaults.
 */
import { isCurrencyCode, type CurrencyCode } from '@/lib/money/currencies'

/** Number formats are styles, each shown as itself; 'auto' follows the request. */
export const NUMBER_FORMATS = [
  'auto',
  '1,234.56',
  '1.234,56',
  '1 234,56',
  "1'234.56",
] as const
export type NumberFormat = (typeof NUMBER_FORMATS)[number]

export const THEMES = ['system', 'light', 'dark'] as const
export type ThemePreference = (typeof THEMES)[number]

export interface Preferences {
  /** null: no preference (new groups start in USD). */
  defaultCurrency: CurrencyCode | null
  numberFormat: NumberFormat
  theme: ThemePreference
}

export const DEFAULT_PREFERENCES: Preferences = {
  defaultCurrency: null,
  numberFormat: 'auto',
  theme: 'system',
}

/** The locale each style formats with (Intl). */
export const STYLE_LOCALE: Record<Exclude<NumberFormat, 'auto'>, string> = {
  '1,234.56': 'en-US',
  '1.234,56': 'de-DE',
  '1 234,56': 'fr-FR',
  "1'234.56": 'de-CH',
}

/** Where nothing else says otherwise: static pages, and Auto without a header. */
export const FALLBACK_LOCALE = 'en-US'

/** The locales the app itself formats with: their formatters are kept. */
export const KNOWN_LOCALES: ReadonlySet<string> = new Set([
  FALLBACK_LOCALE,
  ...Object.values(STYLE_LOCALE),
])

const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === 'string' && (list as readonly string[]).includes(v)

/**
 * A profiles row (or nothing) → preferences: each field read on its own,
 * and anything missing or unknown is the default, so an old row or an
 * unexpected value never breaks a page.
 */
export function mergePreferences(row: unknown): Preferences {
  const r =
    row && typeof row === 'object' ? (row as Record<string, unknown>) : {}
  return {
    defaultCurrency: isCurrencyCode(r.default_currency)
      ? r.default_currency
      : DEFAULT_PREFERENCES.defaultCurrency,
    numberFormat: isOneOf(NUMBER_FORMATS, r.number_format)
      ? r.number_format
      : DEFAULT_PREFERENCES.numberFormat,
    theme: isOneOf(THEMES, r.theme) ? r.theme : DEFAULT_PREFERENCES.theme,
  }
}

/** An RFC 9110 qvalue: 0 to 1, at most three decimals. */
const QVALUE = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/

/** Entries read from one header; the rest are ignored. */
const MAX_ENTRIES = 16

/**
 * A language range's quality: 1 when it has none, null when its weight is
 * malformed or out of range (the entry is then ignored). `q` is matched
 * case-insensitively.
 */
function quality(params: string[]): number | null {
  const q = params.map((p) => p.trim()).find((p) => /^q\s*=/i.test(p))
  if (q === undefined) return 1
  const value = q.slice(q.indexOf('=') + 1).trim()
  return QVALUE.test(value) ? Number(value) : null
}

/**
 * A tag as Intl will format with it, or null: extensions and private-use
 * subtags are dropped (Intl.Locale's baseName) and the result is the
 * locale Intl actually resolves, so the set of locales formatters are made
 * for stays bounded by Intl's own data.
 */
function normalised(tag: string): string | null {
  try {
    const [supported] = Intl.NumberFormat.supportedLocalesOf(
      new Intl.Locale(tag).baseName,
    )
    return supported
      ? new Intl.NumberFormat(supported).resolvedOptions().locale
      : null
  } catch {
    return null // A malformed tag.
  }
}

/**
 * A set_preferences answer, strictly: every field present and valid, or
 * null. A write is only reported (and its theme applied) when the row
 * really is one; reads stay permissive (mergePreferences).
 */
export function parseStoredPreferences(row: unknown): Preferences | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const r = row as Record<string, unknown>
  const currency = r.default_currency
  if (currency !== null && !isCurrencyCode(currency)) return null
  if (!isOneOf(NUMBER_FORMATS, r.number_format)) return null
  if (!isOneOf(THEMES, r.theme)) return null
  return {
    defaultCurrency: currency,
    numberFormat: r.number_format,
    theme: r.theme,
  }
}

/**
 * The first locale of an Accept-Language header that Intl supports, or
 * the fallback. Weights are honoured; an entry whose weight is malformed
 * or out of range is ignored, q=0 means "not this one", and '*' is skipped.
 */
export function acceptLanguageLocale(
  header: string | null | undefined,
): string {
  if (!header) return FALLBACK_LOCALE
  const ranked = header
    .split(',')
    .slice(0, MAX_ENTRIES)
    .map((part, index) => {
      const [tag = '', ...params] = part.trim().split(';')
      return { tag: tag.trim(), quality: quality(params), index }
    })
    .filter(
      (l): l is { tag: string; quality: number; index: number } =>
        l.tag !== '' && l.tag !== '*' && l.quality !== null && l.quality > 0,
    )
    .sort((a, b) => b.quality - a.quality || a.index - b.index)
  for (const { tag } of ranked) {
    const locale = normalised(tag)
    if (locale) return locale
  }
  return FALLBACK_LOCALE
}

/** The locale amounts format with, for this preference and request. */
export function resolveLocale(
  format: NumberFormat,
  acceptLanguage: string | null | undefined,
): string {
  return format === 'auto'
    ? acceptLanguageLocale(acceptLanguage)
    : STYLE_LOCALE[format]
}

/**
 * set_preferences' arguments: null leaves a field unchanged; for the
 * currency only, '' clears it back to "no preference".
 */
export interface SetPreferencesArgs {
  p_default_currency: CurrencyCode | '' | null
  p_number_format: NumberFormat | null
  p_theme: ThemePreference | null
}

/**
 * The arguments that change only the fields given. A field left out, or
 * undefined, is sent as null, which set_preferences leaves as it is. Only
 * an explicit null currency means "clear it", sent as ''.
 */
export function preferenceArgs(
  changes: Partial<Preferences>,
): SetPreferencesArgs {
  return {
    p_default_currency:
      changes.defaultCurrency === undefined
        ? null
        : (changes.defaultCurrency ?? ''),
    p_number_format: changes.numberFormat ?? null,
    p_theme: changes.theme ?? null,
  }
}

/** set_preferences' own refusals (docs/preferences.md). */
export const PREFERENCE_ERRORS = [
  'NOT_AUTHENTICATED',
  'UNSUPPORTED_CURRENCY',
  'NUMBER_FORMAT_INVALID',
  'THEME_INVALID',
] as const
