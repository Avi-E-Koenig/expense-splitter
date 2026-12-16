import type { Metadata } from 'next'
import { Suspense } from 'react'
import { SignUpContent } from './sign-up-content'

export const metadata: Metadata = {
  title: 'Create an account · Expense Splitter',
}

export default function SignUpPage({ searchParams }: PageProps<'/sign-up'>) {
  return (
    <Suspense fallback={<div className="h-8" />}>
      <SignUpContent searchParams={searchParams} />
    </Suspense>
  )
}
