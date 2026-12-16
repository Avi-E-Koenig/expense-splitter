'use client'

import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react'
import { formatMoney } from '@/lib/money/format'
import { minorUnits, type CurrencyCode } from '@/lib/money/currencies'
import {
  NUMBER_FORMATS,
  preferenceArgs,
  STYLE_LOCALE,
  THEMES,
  type NumberFormat,
  type Preferences,
  type ThemePreference,
} from '@/lib/preferences/contract'
import { applyThemePreference, savedTheme, subscribeToTheme } from '@/lib/theme'
import {
  beginThemeWrite,
  endThemeWrite,
  isLatestThemeWrite,
} from '@/lib/theme-writes'
import { input, primary } from '@/app/groups/_components/manage/ui'
import { savePreferencesAction } from '../actions'

/** 1,234.56 in the currency's own minor units (¥1,235, KWD 1,234.560). */
function sampleMinor(currency: CurrencyCode): bigint {
  const digits = minorUnits(currency)
  return digits >= 2
    ? 123456n * 10n ** BigInt(digits - 2)
    : BigInt(Math.round(1234.56 * 10 ** digits))
}

const THEME_LABEL: Record<ThemePreference, string> = {
  system: 'System (follows your device)',
  light: 'Light',
  dark: 'Dark',
}

type Status =
  | { kind: 'idle' }
  | { kind: 'saved' }
  | { kind: 'nothing' }
  | { kind: 'error'; message: string; field: Field | null }

const UNCONFIRMED =
  "We couldn't confirm that your settings were saved. Check your connection and try again."

const FIELDS = ['defaultCurrency', 'numberFormat', 'theme'] as const
type Field = (typeof FIELDS)[number]

/** set_preferences' field refusals → the control at fault. */
const FIELD_OF_CODE: Record<string, Field> = {
  UNSUPPORTED_CURRENCY: 'defaultCurrency',
  NUMBER_FORMAT_INVALID: 'numberFormat',
  THEME_INVALID: 'theme',
}

const samePreferences = (a: Preferences, b: Preferences) =>
  FIELDS.every((f) => a[f] === b[f])

/**
 * What to send: every field that differs from the saved preferences, and
 * every field whose last save went unconfirmed (it may have committed, so
 * "back to the saved value" must still be sent).
 */
export function pendingChanges(
  saved: Preferences,
  form: Preferences,
  unconfirmed: ReadonlySet<Field>,
): Partial<Preferences> {
  const changes = changedFields(saved, form)
  for (const f of unconfirmed) Object.assign(changes, { [f]: form[f] })
  return changes
}

/**
 * Newer saved preferences (the page refreshed: the header toggle, another
 * tab) into the form: a field the user hasn't touched follows them; an
 * edit, or a field still unconfirmed, is kept.
 */
export function reconcile(
  form: Preferences,
  saved: Preferences,
  next: Preferences,
  unconfirmed: ReadonlySet<Field>,
): Preferences {
  const out = { ...form }
  for (const f of FIELDS) {
    if (form[f] === saved[f] && !unconfirmed.has(f)) {
      Object.assign(out, { [f]: next[f] })
    }
  }
  return out
}

/** What changed between the saved preferences and the form. */
export function changedFields(
  saved: Preferences,
  form: Preferences,
): Partial<Preferences> {
  const changes: Partial<Preferences> = {}
  if (form.defaultCurrency !== saved.defaultCurrency) {
    changes.defaultCurrency = form.defaultCurrency
  }
  if (form.numberFormat !== saved.numberFormat) {
    changes.numberFormat = form.numberFormat
  }
  if (form.theme !== saved.theme) changes.theme = form.theme
  return changes
}

/**
 * The form for one account: keyed by the user id, so a refresh that finds
 * another account signed in starts a fresh form. A draft or an unconfirmed
 * field from account A must never be saved as B's.
 */
export function AccountSettingsForm(props: Parameters<typeof SettingsForm>[0]) {
  return <SettingsForm key={props.userId} {...props} />
}

export function SettingsForm({
  userId,
  initial,
  stored,
  currencies,
  autoLocale,
  disabled,
}: {
  /** The account the page was rendered for. */
  userId: string
  initial: Preferences
  /** The account has a profiles row (false: `initial` is the defaults). */
  stored: boolean
  currencies: readonly CurrencyCode[]
  /** The locale Automatic resolves to for this browser. */
  autoLocale: string
  /** The preferences can't be saved (no schema yet, or the read failed). */
  disabled: boolean
}) {
  const id = useId()
  const [saved, setSaved] = useState(initial)
  const [form, setForm] = useState(initial)
  const [unconfirmed, setUnconfirmed] = useState<ReadonlySet<Field>>(
    () => new Set(),
  )
  const [pending, setPending] = useState(false)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [hasRow, setHasRow] = useState(stored)
  const [themeTouched, setThemeTouched] = useState(false)
  /** Set before a save's await: focus the field at fault once it's enabled. */
  const refocus = useRef(false)
  const fieldRefs = useRef<Partial<Record<Field, HTMLElement | null>>>({})
  /**
   * Mounted: only then may an answer apply a theme to the whole page. An
   * account switch remounts the form (AccountSettingsForm's key), so a
   * late answer for account A never repaints B's page; its write still
   * settles (endThemeWrite).
   */
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // The page refreshed with newer saved preferences: adopt them where the
  // form is untouched (adjusting state during render, not in an effect).
  const [seen, setSeen] = useState(initial)
  if (!samePreferences(initial, seen)) {
    setSeen(initial)
    setForm(reconcile(form, saved, initial, unconfirmed))
    setSaved(initial)
  }
  if (stored && !hasRow) setHasRow(true)

  // No row yet: the theme in effect is this device's own choice, so the
  // form shows it and the first save keeps it (instead of System).
  const localTheme = useSyncExternalStore(
    subscribeToTheme,
    savedTheme,
    () => null,
  )
  const effective: Preferences =
    !hasRow && !themeTouched && localTheme !== null
      ? { ...form, theme: localTheme }
      : form

  // A refused field gets focus back once the fieldset is enabled again.
  const errorField = status.kind === 'error' ? status.field : null
  useEffect(() => {
    if (pending || !refocus.current || errorField === null) return
    refocus.current = false
    fieldRefs.current[errorField]?.focus()
  }, [pending, errorField])

  const sampleCurrency = effective.defaultCurrency ?? 'USD'
  const sample = (format: NumberFormat) =>
    formatMoney(
      sampleMinor(sampleCurrency),
      sampleCurrency,
      format === 'auto' ? autoLocale : STYLE_LOCALE[format],
    )

  function change(patch: Partial<Preferences>) {
    if (patch.theme !== undefined) setThemeTouched(true)
    setForm((f) => ({ ...f, ...patch }))
    setStatus({ kind: 'idle' })
  }

  /** Fields sent without an answer: resent until a save confirms them. */
  function markUnconfirmed(changes: Partial<Preferences>) {
    setUnconfirmed((u) => new Set([...u, ...(Object.keys(changes) as Field[])]))
  }

  function failed(message: string, field: Field | null = null) {
    setStatus({ kind: 'error', message, field })
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (pending || disabled) return
    const changes = pendingChanges(saved, effective, unconfirmed)
    // No row yet: a theme chosen here is sent even when it equals the
    // default baseline (System), or a local Dark would stay in effect.
    if (!hasRow && themeTouched) changes.theme = effective.theme
    if (Object.keys(changes).length === 0) {
      setStatus({ kind: 'nothing' })
      return
    }
    setPending(true)
    refocus.current = true
    // Every answer carries the stored theme: it is applied only if no
    // newer theme write (the header toggle) began meanwhile.
    const write = beginThemeWrite(userId)
    let wrote = false
    try {
      const outcome = await savePreferencesAction(
        userId,
        preferenceArgs(changes),
      )
      if (outcome.status === 'saved') {
        // The row as stored: the truth for every field, so nothing is
        // unconfirmed any more. The form was locked meanwhile.
        setSaved(outcome.preferences)
        setForm(outcome.preferences)
        setUnconfirmed(new Set())
        setHasRow(true)
        wrote = true
        if (
          mounted.current &&
          isLatestThemeWrite(userId, write) &&
          outcome.preferences.theme !== savedTheme()
        ) {
          applyThemePreference(outcome.preferences.theme)
        }
        setStatus({ kind: 'saved' })
      } else if (outcome.status === 'rejected') {
        failed(outcome.message, FIELD_OF_CODE[outcome.code] ?? null)
      } else {
        markUnconfirmed(changes)
        failed(UNCONFIRMED)
      }
    } catch {
      markUnconfirmed(changes)
      failed(UNCONFIRMED)
    } finally {
      endThemeWrite(userId, wrote)
      setPending(false)
    }
  }

  const errorId = `${id}-error`
  /** A control's description: its hint, and the error when it's at fault. */
  const describedBy = (field: Field, hint?: string) =>
    [hint, errorField === field ? errorId : undefined]
      .filter(Boolean)
      .join(' ') || undefined

  const radio = 'size-5 shrink-0 accent-accent'
  const option =
    'flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 hover:bg-bg-secondary has-disabled:cursor-default'

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-8">
      {/* Locked while saving: the answer replaces the form's values. */}
      <fieldset disabled={disabled || pending} className="space-y-8">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-currency`} className="font-semibold">
            Default currency
          </label>
          <select
            id={`${id}-currency`}
            ref={(el) => {
              fieldRefs.current.defaultCurrency = el
            }}
            value={effective.defaultCurrency ?? ''}
            onChange={(e) =>
              change({
                defaultCurrency:
                  e.target.value === ''
                    ? null
                    : (e.target.value as CurrencyCode),
              })
            }
            aria-describedby={describedBy(
              'defaultCurrency',
              `${id}-currency-hint`,
            )}
            aria-invalid={errorField === 'defaultCurrency' || undefined}
            className={`${input} max-w-xs`}
          >
            <option value="">No preference (USD)</option>
            {currencies.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <p id={`${id}-currency-hint`} className="text-sm text-text-secondary">
            New groups start in this currency. Existing groups keep their own.
          </p>
        </div>

        <fieldset
          className="space-y-1"
          aria-describedby={describedBy('numberFormat')}
          aria-invalid={errorField === 'numberFormat' || undefined}
        >
          <legend className="mb-1.5 font-semibold">Number format</legend>
          {NUMBER_FORMATS.map((f) => (
            <label key={f} className={option}>
              <input
                type="radio"
                name="numberFormat"
                value={f}
                checked={effective.numberFormat === f}
                ref={(el) => {
                  if (effective.numberFormat === f) {
                    fieldRefs.current.numberFormat = el
                  }
                }}
                onChange={() => change({ numberFormat: f })}
                aria-describedby={describedBy('numberFormat')}
                className={radio}
              />
              <span>
                {f === 'auto' ? 'Automatic, from your browser’s language' : f}{' '}
                <span className="ml-2 font-mono text-sm text-text-secondary tabular-nums">
                  {sample(f)}
                </span>
              </span>
            </label>
          ))}
        </fieldset>

        <fieldset
          className="space-y-1"
          aria-describedby={describedBy('theme')}
          aria-invalid={errorField === 'theme' || undefined}
        >
          <legend className="mb-1.5 font-semibold">Theme</legend>
          {THEMES.map((t) => (
            <label key={t} className={option}>
              <input
                type="radio"
                name="theme"
                value={t}
                checked={effective.theme === t}
                ref={(el) => {
                  if (effective.theme === t) fieldRefs.current.theme = el
                }}
                onChange={() => change({ theme: t })}
                aria-describedby={describedBy('theme')}
                className={radio}
              />
              {THEME_LABEL[t]}
            </label>
          ))}
        </fieldset>
      </fieldset>

      {/* Both regions stay mounted (exposed, never display:none) so the
          first message is announced; only their contents change. */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="text-sm empty:sr-only"
      >
        {status.kind === 'saved' && 'Settings saved.'}
        {status.kind === 'nothing' && 'Nothing to save: no changes.'}
      </div>
      <p
        id={errorId}
        role="alert"
        aria-atomic="true"
        className="text-sm text-error empty:sr-only"
      >
        {status.kind === 'error' ? status.message : ''}
      </p>
      <button type="submit" disabled={disabled || pending} className={primary}>
        {pending ? 'Saving…' : 'Save settings'}
      </button>
    </form>
  )
}
