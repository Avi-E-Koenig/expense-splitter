import Link from 'next/link'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { loadGroupList } from '@/lib/dashboard/queries'
import { GroupNav } from '../_components/group-nav'

/**
 * The group shell: the group list (a sidebar from lg up, a disclosure
 * below) beside the page. Sits inside the root layout's header and skip
 * link target. Per group: choosing another group remounts it, which is
 * what sets aria-current and closes the mobile disclosure.
 */
export default function GroupLayout({
  children,
  params,
}: LayoutProps<'/groups/[id]'>) {
  return (
    <div className="mx-auto max-w-page px-4 py-6 lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-8 lg:py-8">
      <aside className="mb-6 lg:mb-0 lg:flex lg:flex-col lg:justify-between">
        <Suspense fallback={<div className="h-10 lg:h-64" />}>
          <Nav params={params} />
        </Suspense>
        <footer className="mt-6 hidden px-3 text-xs text-text-secondary lg:block">
          <Link
            href="/privacy"
            className="underline underline-offset-2 hover:text-text-primary"
          >
            Privacy
          </Link>
        </footer>
      </aside>
      <div className="min-w-0">
        {children}
        <footer className="mt-10 border-t border-border-subtle pt-4 text-xs text-text-secondary lg:hidden">
          <Link
            href="/privacy"
            className="underline underline-offset-2 hover:text-text-primary"
          >
            Privacy
          </Link>
        </footer>
      </div>
    </div>
  )
}

async function Nav({ params }: Pick<LayoutProps<'/groups/[id]'>, 'params'>) {
  // Per request, never prerendered: it reads this visitor's session.
  await connection()
  const [{ id }, groups] = await Promise.all([params, loadGroupList()])
  return <GroupNav groups={groups} currentId={id} />
}
