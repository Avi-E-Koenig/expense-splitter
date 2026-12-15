import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { vercelEnvOf } from '@/lib/deploy-env'
import { ChartsFixture } from './fixture'

/**
 * Test fixture for e2e/charts.spec.ts: the charts on fixed data, until the
 * dashboard renders them (#15 follow-up). Gated exactly like the turnstile
 * fixture: only on a local build; any Vercel deployment answers 404.
 */
export default function Page() {
  return (
    <main className="mx-auto max-w-content px-4 py-10">
      <Suspense>
        <LocalOnly />
      </Suspense>
    </main>
  )
}

async function LocalOnly() {
  await connection()
  if (vercelEnvOf(process.env) !== 'local') notFound()
  return <ChartsFixture />
}
