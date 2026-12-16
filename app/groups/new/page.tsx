import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { currentUserId } from '@/lib/dashboard/queries'
import { SUPPORTED_CURRENCIES } from '@/lib/money/currencies'
import { loadPreferences } from '@/lib/preferences/server'
import { NewGroupForm } from '../_components/manage/new-group-form'

export const metadata: Metadata = {
  title: 'New group · Expense Splitter',
  robots: { index: false },
}

export default function NewGroupPage() {
  return (
    <main className="max-w-xl space-y-6">
      <h1 className="text-3xl font-extrabold">New group</h1>
      <Suspense fallback={<p className="text-text-secondary">Loading…</p>}>
        <Form />
      </Suspense>
    </main>
  )
}

async function Form() {
  // Per request: it reads this visitor's session.
  await connection()
  const [userId, read] = await Promise.all([currentUserId(), loadPreferences()])
  // The proxy sends a signed-out visitor to sign in first.
  if (!userId) notFound()
  // The 20-owned-groups limit is create_group's (GROUP_LIMIT): the
  // sidebar's list also holds groups you joined, so it can't be counted
  // here.
  return (
    <>
      <NewGroupForm
        userId={userId}
        currencies={SUPPORTED_CURRENCIES}
        defaultCurrency={read.preferences.defaultCurrency ?? 'USD'}
        defaultName=""
      />
    </>
  )
}
