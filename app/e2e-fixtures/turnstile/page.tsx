import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { vercelEnvOf } from '@/lib/deploy-env'
import { TurnstileFixture } from './fixture'

/**
 * Test fixture for e2e/turnstile.spec.ts: the widget on its own, until a
 * real form uses it. Only on a local build; any Vercel deployment answers
 * 404.
 */
export default function Page() {
  return (
    <main className="mx-auto max-w-content px-4 py-16">
      <Suspense>
        <LocalOnly />
      </Suspense>
    </main>
  )
}

async function LocalOnly() {
  await connection()
  if (vercelEnvOf(process.env) !== 'local') notFound()
  return <TurnstileFixture />
}
