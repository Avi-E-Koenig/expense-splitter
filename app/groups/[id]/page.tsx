import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { createReadOnlyClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/uuid'

export const metadata: Metadata = {
  title: 'Group · Expense Splitter',
  robots: { index: false },
}

/**
 * Placeholder: the guest flow (#7) lands here. The group dashboard (#25)
 * replaces this file.
 */
export default function GroupPage({ params }: PageProps<'/groups/[id]'>) {
  return (
    <main className="mx-auto max-w-content px-4 py-16">
      <Suspense>
        <Group params={params} />
      </Suspense>
    </main>
  )
}

async function Group({ params }: Pick<PageProps<'/groups/[id]'>, 'params'>) {
  // Per request, never prerendered: it reads this visitor's session.
  await connection()
  const { id } = await params
  // A malformed id is a 404 without a database round trip.
  if (!isUuid(id)) notFound()

  // RLS returns the row only to an active member: anyone else gets a 404,
  // the same as for a group that doesn't exist.
  const supabase = await createReadOnlyClient()
  const { data, error } = await supabase
    .from('groups')
    .select('name')
    .eq('id', id)
    .maybeSingle()
  // A failed query is an error, not a missing group.
  if (error) throw new Error('Could not load the group')
  if (!data) notFound()

  return (
    <>
      <h1 className="text-2xl font-extrabold">{data.name}</h1>
      <p className="mt-4">Dashboard coming soon.</p>
    </>
  )
}
