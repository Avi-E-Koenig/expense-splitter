import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { headers } from 'next/headers'
import { DANGER } from '@/components/account/danger'
import { ThemeSync } from '@/components/theme-sync'
import { currentClaims } from '@/lib/auth/session'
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
  const claims = await currentClaims()
  const userId = typeof claims?.sub === 'string' ? claims.sub : null
  // The proxy sends a signed-out visitor to sign in first.
  if (!claims || !userId) notFound()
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
      <DeleteAccountSection guest={claims.is_anonymous === true} />
    </>
  )
}

/**
 * The way to /settings/delete-account (#28). A guest gets what that page
 * tells them: no self-deletion in v1, ask through the privacy page.
 */
function DeleteAccountSection({ guest }: { guest: boolean }) {
  return (
    <section
      aria-labelledby="delete-account-heading"
      className="mt-10 space-y-3 rounded-xl border border-error p-4"
    >
      <h2 id="delete-account-heading" className="text-lg font-bold">
        Delete account
      </h2>
      {guest ? (
        <p className="text-text-secondary">
          You&rsquo;re using a guest demo. Guest data can&rsquo;t be deleted
          from here yet: see{' '}
          <Link href="/privacy#delete" className="text-accent underline">
            how to ask us to delete it
          </Link>
          .
        </p>
      ) : (
        <>
          <p className="text-text-secondary">
            Deletes your sign-in and settings, and removes you from your groups.
            You&rsquo;ll see what happens to each group you own before you
            confirm.
          </p>
          <Link
            href="/settings/delete-account"
            className={`${DANGER} inline-flex items-center`}
          >
            Delete account
          </Link>
        </>
      )}
    </section>
  )
}
