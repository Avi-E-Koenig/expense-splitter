import type { Metadata } from 'next'
import { Suspense } from 'react'
import { SignInContent } from './sign-in-content'

export const metadata: Metadata = { title: 'Sign in · Expense Splitter' }

export default function SignInPage({ searchParams }: PageProps<'/sign-in'>) {
  return (
    <>
      <h1 className="text-2xl font-extrabold">Sign in</h1>
      <Suspense>
        <SignInContent searchParams={searchParams} />
      </Suspense>
    </>
  )
}
