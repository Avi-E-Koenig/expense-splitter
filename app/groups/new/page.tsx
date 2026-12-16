import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { currentUserId, loadGroupList } from '@/lib/dashboard/queries'
import { SUPPORTED_CURRENCIES } from '@/lib/money/currencies'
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
  const userId = await currentUserId()
  // The proxy sends a signed-out visitor to sign in first.
  if (!userId) notFound()
  const groups = await loadGroupList()
  return (
    <>
      {groups.length >= 20 && (
        <p className="rounded-md border border-warning p-3 text-sm">
          You can be in up to 20 groups you own. Delete one you no longer need
          before creating another.
        </p>
      )}
      <NewGroupForm
        userId={userId}
        currencies={SUPPORTED_CURRENCIES}
        defaultName=""
      />
    </>
  )
}
