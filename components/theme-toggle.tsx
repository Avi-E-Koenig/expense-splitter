'use client'

import { Moon, Sun } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { chooseTheme, getTheme, subscribeToTheme } from '@/lib/theme'

// The server can't know the theme, so its snapshot is null: the button
// renders without aria-pressed, then React fills it in right after
// hydration without a mismatch. The icon never waits for JavaScript:
// CSS picks it from the same data-theme / OS rules as the tokens.
const getServerTheme = () => null

export function ThemeToggle() {
  const theme = useSyncExternalStore(subscribeToTheme, getTheme, getServerTheme)

  return (
    <button
      type="button"
      aria-label="Dark theme"
      aria-pressed={theme === null ? undefined : theme === 'dark'}
      onClick={() => chooseTheme(getTheme() === 'dark' ? 'light' : 'dark')}
      className="inline-flex size-11 items-center justify-center rounded-md border border-border text-text-secondary hover:bg-bg-tertiary hover:text-text-primary"
    >
      <Moon aria-hidden className="size-5 dark:hidden" strokeWidth={1.75} />
      <Sun
        aria-hidden
        className="hidden size-5 dark:block"
        strokeWidth={1.75}
      />
    </button>
  )
}
