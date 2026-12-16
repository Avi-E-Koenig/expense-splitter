import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { headers } from 'next/headers'
import { ThemeSync } from '@/components/theme-sync'
import { currentUserId } from '@/lib/dashboard/queries'
import { SUPPORTED_CURRENCIES } from '@/lib/money/currencies'
import { acceptLanguageLocale } from '@/lib/preferences/contract'
import { loadPreferences } from '@/lib/preferences/server'
import { AccountSettingsForm } from './_components/settings-form'

export const metadata: Metadata = {
  title: 'Settings · Expense Splitter',
  robots: { index: false },
}

export default function SettingsPage() {
  return (
    <main className="mx-auto max-w-xl space-y-6 px-4 py-6 lg:py-8">
      <h1 className="text-3xl font-extrabold">Settings</h1>
      <Suspense fallback={<p className="text-text-secondary">Loading…</p>}>
        <Settings />
      </Suspense>
    </main>
  )
}

async function Settings() {
  // Per request: it reads this visitor's session and preferences.
  await connection()
  const userId = await currentUserId()
  // The proxy sends a signed-out visitor to sign in first.
  if (!userId) notFound()
  const [read, h] = await Promise.all([loadPreferences(), headers()])
  return (
    <>
      {read.status === 'ok' && (
        <ThemeSync
          userId={userId}
          theme={read.saved ? read.preferences.theme : null}
        />
      )}
      {read.status === 'unavailable' && (
        <p className="rounded-md border border-border bg-bg-secondary p-3 text-sm">
          Settings can&rsquo;t be saved yet. Amounts use the format shown as
          Automatic, and new groups start in USD.
        </p>
      )}
      {read.status === 'error' && (
        <p role="alert" className="text-sm text-error">
          We couldn&rsquo;t load your settings. Reload the page to try again.
        </p>
      )}
      <AccountSettingsForm
        userId={userId}
        initial={read.preferences}
        stored={read.status === 'ok' && read.saved}
        currencies={SUPPORTED_CURRENCIES}
        autoLocale={acceptLanguageLocale(h.get('accept-language'))}
        disabled={read.status !== 'ok'}
      />
    </>
  )
}
