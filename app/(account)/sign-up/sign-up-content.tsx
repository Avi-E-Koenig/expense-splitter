import Link from 'next/link'
import { redirect } from 'next/navigation'
import { connection } from 'next/server'
import {
  continueWithGoogle,
  saveGuestWithGoogle,
} from '@/app/(account)/google-actions'
import { ArrivalNotice } from '@/components/auth/arrival-notice'
import { GoogleButton, OrDivider } from '@/components/auth/google-button'
import { SaveGuestForm } from '@/components/auth/save-guest-form'
import { SignUpForm } from '@/components/auth/sign-up-form'
import { googleMessage, googleOutcomeOf } from '@/lib/auth/google-flow'
import { landingPath } from '@/lib/auth/redirect'
import { currentClaims } from '@/lib/auth/session'
import { googleSignInAvailable } from '@/lib/deploy-env'

/** The /sign-up page's body, per request (#18 tests render it directly). */
export async function SignUpContent({
  searchParams,
}: Pick<PageProps<'/sign-up'>, 'searchParams'>) {
  await connection()
  const { google: rawGoogle } = await searchParams
  // After a Google round trip that didn't finish (#18).
  // Flag, secret and environment (deploy-env): never on a preview.
  const googleOn = googleSignInAvailable(process.env)
  const google = googleOn ? googleOutcomeOf(rawGoogle) : null
  const claims = await currentClaims()
  if (claims && !claims.is_anonymous) redirect(await landingPath())
  if (claims?.is_anonymous) {
    // A guest keeps their demo: the same user gains an email (#18).
    return (
      <>
        <h1 className="text-2xl font-extrabold">
          Save your demo as an account
        </h1>
        <p className="mt-2 text-text-secondary">
          Everything you’ve changed stays, under the same account.{' '}
          {googleOn
            ? 'Save it with your Google account, or with an email: we’ll email you a link to confirm the address, then you’ll set a password.'
            : 'We’ll email you a link to confirm the address; then you’ll set a password.'}
        </p>
        {google && <ArrivalNotice>{googleMessage(google, true)}</ArrivalNotice>}
        {googleOn && (
          <>
            <div className="mt-6">
              <GoogleButton
                action={saveGuestWithGoogle}
                label="Save with Google"
                fields={{ user: claims.sub }}
              />
            </div>
            <OrDivider />
          </>
        )}
        <SaveGuestForm user={claims.sub} />
        <p className="mt-6 text-sm text-text-secondary">
          Have an account already? Signing in to it leaves this demo.{' '}
          <Link href="/sign-in" className="text-accent underline">
            Sign in
          </Link>
        </p>
      </>
    )
  }
  return (
    <>
      <h1 className="text-2xl font-extrabold">Create an account</h1>
      {google && <ArrivalNotice>{googleMessage(google, false)}</ArrivalNotice>}
      {googleOn && (
        <>
          <div className="mt-6">
            <GoogleButton
              action={continueWithGoogle}
              label="Continue with Google"
            />
          </div>
          <OrDivider />
        </>
      )}
      <SignUpForm />
      <p className="mt-6 text-sm text-text-secondary">
        Have an account?{' '}
        <Link href="/sign-in" className="text-accent underline">
          Sign in
        </Link>
      </p>
    </>
  )
}
