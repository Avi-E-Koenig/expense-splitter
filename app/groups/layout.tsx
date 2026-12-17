import Link from 'next/link'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { ThemeSync } from '@/components/theme-sync'
import {
  claimMemberLinks,
  currentUserId,
  isGuest,
  loadGroupList,
} from '@/lib/dashboard/queries'
import { loadPreferences, pageLocale } from '@/lib/preferences/server'
import { GroupNav } from './_components/group-nav'

/**
 * The group shell: the group list (a sidebar from lg up, a disclosure
 * below) beside the page. Sits inside the root layout's header and skip
 * link target. Shared by every group, so switching groups keeps it
 * mounted: focus stays on the link just chosen, and the list isn't
 * fetched again. The link for the open group is marked client-side
 * (nav-link.tsx), from the URL.
 */
export default function GroupsLayout({ children }: LayoutProps<'/groups'>) {
  return (
    // overflow-wrap is inherited: any name or amount, however long and
    // unbroken (names up to 100 characters), wraps instead of overflowing.
    <div className="mx-auto max-w-page px-4 py-6 [overflow-wrap:anywhere] lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-8 lg:py-8">
      <aside className="mb-6 lg:mb-0 lg:flex lg:flex-col lg:justify-between">
        <Suspense fallback={<div className="h-10 lg:h-64" />}>
          <Nav />
        </Suspense>
        <footer className="mt-6 hidden px-3 text-xs text-text-secondary lg:block">
          <PrivacyLink />
        </footer>
      </aside>
      <div className="min-w-0">
        {children}
        <footer className="mt-10 border-t border-border-subtle pt-4 text-xs text-text-secondary lg:hidden">
          <PrivacyLink />
        </footer>
      </div>
    </div>
  )
}

function PrivacyLink() {
  return (
    <Link
      href="/privacy"
      className="underline underline-offset-2 hover:text-text-primary"
    >
      Privacy
    </Link>
  )
}

async function Nav() {
  // Per request, never prerendered: it reads this visitor's session.
  await connection()
  const [groups, locale, read, userId, claimed, guest] = await Promise.all([
    loadGroupList(),
    pageLocale(),
    loadPreferences(),
    currentUserId(),
    // The same per-request claim the loaders awaited (#19): what it linked.
    claimMemberLinks(),
    isGuest(),
  ])
  return (
    <>
      {/* The profile's theme (#27), reconciled on every fresh read; the
          header's toggle saves to it while a group page is open. */}
      {userId && read.status === 'ok' && (
        <ThemeSync
          userId={userId}
          theme={read.saved ? read.preferences.theme : null}
        />
      )}
      <GroupNav
        groups={groups}
        locale={locale}
        added={claimed.map((c) => c.group_name)}
        guestId={guest && userId ? userId : undefined}
      />
    </>
  )
}
