// Theme = the starter's strategy (starter/tokens.css): no data-theme on
// <html> follows the OS; data-theme="light" | "dark" is a saved manual choice.

import { supersedeThemeWrites } from './theme-writes'

export type Theme = 'light' | 'dark'

export const THEME_STORAGE_KEY = 'theme'
const CHANGE_EVENT = 'themechange'
const DARK_QUERY = '(prefers-color-scheme: dark)'

export function parseTheme(value: unknown): Theme | null {
  return value === 'light' || value === 'dark' ? value : null
}

/**
 * Runs inline in <head> before first paint, so a saved choice is applied
 * before anything renders (no flash). Kept static, with no per-request
 * values, so a future CSP can allow it by hash. Only a valid value is
 * written to the DOM.
 */
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}})()`

/** The theme on screen now: the manual choice if any, otherwise the OS. */
export function getTheme(): Theme {
  const chosen = parseTheme(document.documentElement.getAttribute('data-theme'))
  if (chosen) return chosen
  return window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light'
}

/**
 * The theme last known to be in storage on this device: set only by a
 * successful write here, a storage event or a first read. The page's
 * data-theme can differ (a write the storage refused), so it is no guide
 * to what another tab's clear() removed. undefined: not read yet.
 */
let storedTheme: Theme | null | undefined

function knownStoredTheme(): Theme | null {
  if (storedTheme === undefined) {
    try {
      storedTheme = parseTheme(localStorage.getItem(THEME_STORAGE_KEY))
    } catch {
      storedTheme = null
    }
  }
  return storedTheme
}

/**
 * Each storage event's verdict (does it change the theme?), decided once by
 * its first listener: that one updates storedTheme, so the others must not
 * decide again.
 */
const storageVerdicts = new WeakMap<StorageEvent, boolean>()

/** Applies a manual choice and saves it; storage may be unavailable. */
export function setTheme(theme: Theme): void {
  document.documentElement.setAttribute('data-theme', theme)
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme)
    storedTheme = theme
  } catch {
    // Private mode or blocked storage: the choice lasts for this page only.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT))
}

/** Back to following the OS: the saved choice is removed. */
export function clearTheme(): void {
  document.documentElement.removeAttribute('data-theme')
  try {
    localStorage.removeItem(THEME_STORAGE_KEY)
    storedTheme = null
  } catch {
    // Storage unavailable: nothing was saved there.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT))
}

/** The choice saved on this device: light, dark, or system (none). */
export function savedTheme(): Theme | 'system' {
  try {
    return parseTheme(localStorage.getItem(THEME_STORAGE_KEY)) ?? 'system'
  } catch {
    return (
      parseTheme(document.documentElement.getAttribute('data-theme')) ??
      'system'
    )
  }
}

type ThemeSaver = (theme: Theme | 'system') => void
let saver: ThemeSaver | null = null

/**
 * Where a manual choice is also saved (#27: the profile), while a
 * signed-in page has one registered. Returns the unregister function.
 */
export function registerThemeSaver(save: ThemeSaver): () => void {
  saver = save
  return () => {
    if (saver === save) saver = null
  }
}

/** A manual choice: applied and saved here, and on the profile if any. */
export function chooseTheme(theme: Theme | 'system'): void {
  applyThemePreference(theme)
  saver?.(theme)
}

/** Applies a profile's theme preference (#27) on this device. */
export function applyThemePreference(theme: Theme | 'system'): void {
  if (theme === 'system') clearTheme()
  else setTheme(theme)
}

/**
 * Notifies on anything that can change the visible theme: a toggle here, a
 * toggle in another tab (storage event) or an OS switch while following it.
 */
export function subscribeToTheme(onChange: () => void): () => void {
  const media = window.matchMedia(DARK_QUERY)
  // Read now: by the time a storage event arrives, storage has changed.
  knownStoredTheme()
  const onStorage = (event: StorageEvent) => {
    // key is null when another tab calls localStorage.clear().
    if (event.key !== null && event.key !== THEME_STORAGE_KEY) return
    let changed = storageVerdicts.get(event)
    if (changed === undefined) {
      // A clear() changed the theme only if one was stored: otherwise a
      // page-only choice (storage refused it) and the writes in flight
      // stand.
      changed = event.key !== null || knownStoredTheme() !== null
      storageVerdicts.set(event, changed)
      if (changed) {
        storedTheme = parseTheme(event.newValue)
        // Newer than any profile write in flight here: its answer must not
        // put back the older theme it carries (#122).
        supersedeThemeWrites()
      }
    }
    if (!changed) return
    const theme = parseTheme(event.newValue)
    if (theme) document.documentElement.setAttribute('data-theme', theme)
    else document.documentElement.removeAttribute('data-theme')
    onChange()
  }
  media.addEventListener('change', onChange)
  window.addEventListener('storage', onStorage)
  window.addEventListener(CHANGE_EVENT, onChange)
  return () => {
    media.removeEventListener('change', onChange)
    window.removeEventListener('storage', onStorage)
    window.removeEventListener(CHANGE_EVENT, onChange)
  }
}
