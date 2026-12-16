import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = {
  title: 'Account deleted · Expense Splitter',
  robots: { index: false },
}

/** Where a finished account deletion lands (#28), signed out. */
export default function AccountDeletedPage() {
  return (
    <main className="mx-auto w-full max-w-md px-4 py-12">
      <h1 className="text-2xl font-extrabold">Your account is deleted</h1>
      <p className="mt-4">
        You’re signed out, and your sign-in and email address are gone. Groups
        you shared keep your name in their history.
      </p>
      <p className="mt-6">
        <Link href="/" className="text-accent underline">
          Back to the home page
        </Link>
      </p>
    </main>
  )
}
