import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { DeleteAccountForm } from '@/components/account/delete-account-form'
import { STALE_SIGN_IN, SignInAgain } from '@/components/account/sign-in-again'
import { Notice } from '@/components/auth/notices'
import {
  type AffectedGroup,
  isRecentSignInNow,
  parsePreview,
} from '@/lib/account/deletion'
import { currentClaims } from '@/lib/auth/session'
import { hasAdminConfig } from '@/lib/deploy-env'
import { createReadOnlyClient } from '@/lib/supabase/server'

export const metadata: Metadata = {
  title: 'Delete account · Expense Splitter',
  robots: { index: false },
}

export default function DeleteAccountPage({
  searchParams,
}: PageProps<'/settings/delete-account'>) {
  return (
    <main className="mx-auto w-full max-w-md px-4 py-12">
      <h1 className="text-2xl font-extrabold">Delete your account</h1>
      <Suspense>
        <DeleteAccount searchParams={searchParams} />
      </Suspense>
    </main>
  )
}

/**
 * Accounts only (#28): a guest's demo data isn't deleted from here in v1
 * (the privacy page explains). The sign-in must be under 10 minutes old,
 * then the page lists what happens to each owned group before the typed
 * confirmation. The action re-checks all of it.
 */
async function DeleteAccount({
  searchParams,
}: Pick<PageProps<'/settings/delete-account'>, 'searchParams'>) {
  await connection()
  const { changed } = await searchParams
  const claims = await currentClaims()
  if (!claims) redirect('/sign-in?next=%2Fsettings%2Fdelete-account')
  if (claims.is_anonymous) {
    return (
      <Notice>
        You’re using a guest demo. Guest data can’t be deleted from here yet:
        see{' '}
        <Link href="/privacy#delete" className="text-accent underline">
          how to ask us to delete it
        </Link>
        .
      </Notice>
    )
  }
  if (!isRecentSignInNow(claims)) {
    return (
      <>
        <p className="mt-4">{STALE_SIGN_IN}</p>
        <SignInAgain />
      </>
    )
  }

  // The action needs the admin client for its second step; without one
  // (a preview, a missing key) offer nothing rather than half a deletion.
  if (!hasAdminConfig(process.env)) {
    return (
      <Notice>
        Deleting an account isn’t available on this deployment. Nothing has been
        changed.
      </Notice>
    )
  }

  const supabase = await createReadOnlyClient()
  const { data, error } = await supabase.rpc('account_deletion_preview')
  const preview = error ? null : parsePreview(data)
  if (!preview) {
    return (
      <Notice>
        We couldn’t check what deleting your account would change, so it can’t
        be deleted right now. Reload the page to try again.
      </Notice>
    )
  }

  return (
    <>
      <p className="mt-2 text-text-secondary">
        For{' '}
        <strong className="text-text-primary">
          {typeof claims.email === 'string' ? claims.email : 'your account'}
        </strong>
        . This can’t be undone.
      </p>
      {changed === '1' && (
        <Notice>
          What deleting your account would do changed since you opened this
          page, so nothing was deleted. Check the list below and confirm again.
        </Notice>
      )}
      <h2 className="mt-8 text-lg font-bold">Groups you own</h2>
      <GroupOutcomes groups={preview.groups} />
      <h2 className="mt-8 text-lg font-bold">Everything else</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>Your sign-in, email address and settings are deleted.</li>
        <li>You leave every group you’re a member of.</li>
        <li>
          Your name stays in other people’s groups, marked as a deleted account,
          so their expenses and balances still add up.
        </li>
      </ul>
      {/* Keyed by plan: a changed plan starts the confirmation over. */}
      <DeleteAccountForm
        key={preview.plan}
        user={claims.sub}
        plan={preview.plan}
      />
    </>
  )
}

function GroupOutcomes({ groups }: { groups: AffectedGroup[] }) {
  if (groups.length === 0) {
    return <p className="mt-2">You don’t own any groups.</p>
  }
  return (
    <ul className="mt-2 space-y-2">
      {groups.map((g) => (
        <li key={g.groupId} className="rounded-md border border-border p-3">
          <strong className="break-words">{g.name}</strong>
          <span className="block text-sm text-text-secondary">
            {g.outcome === 'transfer'
              ? `Ownership passes to ${g.successor}.`
              : g.unsettled
                ? 'Deleted, with its unsettled balances: nobody else in it has an account.'
                : 'Deleted: nobody else in it has an account.'}
          </span>
        </li>
      ))}
    </ul>
  )
}
