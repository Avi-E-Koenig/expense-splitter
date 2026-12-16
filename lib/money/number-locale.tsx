'use client'

import { createContext, useContext, type ReactNode } from 'react'
import { FALLBACK_LOCALE } from '@/lib/preferences/contract'

/**
 * The locale amounts are formatted with on this page (#27): resolved once
 * on the server (the number-format preference, or Accept-Language for
 * Auto) and handed to client components, so the server's HTML and the
 * hydrated page format alike. Without a provider: en-US.
 *
 * An intentional change, not only plumbing: the add-expense and settle
 * sheets used to format with the runtime's default locale, so a German
 * browser showed "40,00 $" there while the server-rendered page around it
 * said "$40.00" (and hydration could disagree). They now take this
 * locale, like the rest of the page (e2e/dashboard-number-locale.spec.ts).
 */
const NumberLocale = createContext<string>(FALLBACK_LOCALE)

export function NumberLocaleProvider({
  locale,
  children,
}: {
  locale: string
  children: ReactNode
}) {
  return <NumberLocale value={locale}>{children}</NumberLocale>
}

export function useNumberLocale(): string {
  return useContext(NumberLocale)
}
