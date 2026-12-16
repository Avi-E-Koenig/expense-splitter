import type { Metadata } from 'next'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { sharing } from '@/lib/seo'
import { googleSignInAvailable } from '@/lib/deploy-env'

const TITLE = 'Privacy · Expense Splitter'
const DESCRIPTION =
  'What Expense Splitter stores, who processes it, what happens to guest data and how to make a request about your data.'

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  ...sharing({ path: '/privacy', title: TITLE, description: DESCRIPTION }),
}

// Every statement here must describe what the live app does. Features that
// aren't built yet are labelled "planned" in the text. Claims marked
// TODO-verify depend on work in flight; the PR for #21 lists them so they're
// checked against the implementation before #21 closes.

const LAST_UPDATED = '15 December 2026'

const OPERATOR = 'Avi E. Koenig'
const CONTACT = 'privacy@avi-koenig.dev'

const ADDENDUM_URL = 'https://www.cloudflare.com/turnstile-privacy-policy/'

function Section({
  id,
  title,
  children,
}: {
  id: string
  title: string
  children: ReactNode
}) {
  return (
    <section aria-labelledby={id} className="mt-12">
      <h2 id={id} className="text-xl font-semibold">
        {title}
      </h2>
      <div className="mt-3 space-y-3 text-text-secondary [&_strong]:font-semibold [&_strong]:text-text-primary [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-5">
        {children}
      </div>
    </section>
  )
}

function Mail() {
  return (
    <a
      href={`mailto:${CONTACT}`}
      className="font-semibold text-accent underline underline-offset-4 hover:text-accent-hover"
    >
      {CONTACT}
    </a>
  )
}

function External({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      className="font-semibold text-accent underline underline-offset-4 hover:text-accent-hover"
    >
      {children}
    </a>
  )
}

export default function Privacy() {
  // Offered only where it can run: never on a preview (deploy-env).
  const googleOn = googleSignInAvailable(process.env)
  return (
    <main className="mx-auto max-w-content px-4 pt-12 pb-20 sm:px-6">
      <h1 className="text-2xl font-extrabold">Privacy</h1>
      <p className="mt-2 font-mono text-sm text-text-tertiary">
        Last updated <time dateTime="2026-12-15">{LAST_UPDATED}</time>
      </p>
      <p className="mt-6 text-lg text-text-secondary">
        Expense Splitter is a portfolio project run by {OPERATOR}. It stores
        what it needs to split expenses between people. It shows no ads, runs no
        advertising or behavioural analytics, and doesn&apos;t sell your data.
        Questions or requests: <Mail />.
      </p>

      <Section id="store" title="What we store">
        <ul>
          <li>
            <strong>Your account:</strong> your email address and a hashed
            password. Names are kept per group, as the member name each group
            uses for you.
          </li>
          <li>
            <strong>What you enter:</strong> groups, members (by name, and
            optionally an email address), expenses, splits, settlements,
            categories and exchange rates.
          </li>
          <li>
            <strong>Record details:</strong> who created each expense and when
            it was last changed.
          </li>
          {/* TODO-verify: log contents and retention for each provider. */}
          <li>
            <strong>Request logs:</strong> our hosting and sign-in providers
            keep technical logs of requests, including IP address and browser
            details, under their own retention policies.
          </li>
        </ul>
        <p>
          Everyone in a group can see that group&apos;s shared records: its
          members&apos; names, expenses, splits and settlements.
        </p>
      </Section>

      {/* Checked against #7/#25 (guest seed, sign-in cookie, demo marker)
          and #18 (saving the demo: same user id, email, password). */}
      <Section id="guest" title="Guest mode">
        <p>
          <strong>Try as guest</strong> creates a guest account. No email
          address is required. It comes with sample groups, stored in our
          database. Anything you add to the demo, such as an expense, is stored
          there too.
        </p>
        <ul>
          <li>
            <strong>
              Guest data isn&apos;t deleted automatically. Closing the browser
              does not delete it.
            </strong>
          </li>
          <li>
            Only this browser can open your demo, through its sign-in cookie
            (see below). If you clear your cookies, or choose{' '}
            <strong>Start a new demo</strong>, this browser&apos;s access is
            replaced by the new demo&apos;s and you lose access to the earlier
            one. We also try to revoke the earlier session; that is best effort.
          </li>
          <li>
            Please don&apos;t enter sensitive or real financial information in
            the demo.
          </li>
        </ul>
        <p>
          To keep your demo, choose <strong>Save your demo</strong>: you give an
          email address, confirm it from the link we send, and set a password.
          The guest account becomes your account, and everything in the demo
          stays, under the same account. From then on, your email is stored as
          for any account (see Accounts). An email that already has an account
          can&apos;t be used: the two are never merged.
          {googleOn &&
            ' You can also save it with Google instead (see Google sign-in).'}
        </p>
      </Section>

      {/* Checked against #7: @supabase/ssr's sb-<ref>-auth-token cookies
          (path /, SameSite Lax, Secure on https, 400 days). And #51:
          last_group (httpOnly, SameSite Lax, Secure on Vercel, 180 days,
          app/api/last-group/route.ts). */}
      <Section id="storage" title="Browser storage and cookies">
        <ul>
          <li>
            <strong>Sign-in cookies</strong> keep you signed in, as a guest or
            with an account. Each one expires 400 days after it was last
            renewed, and it&apos;s renewed whenever your session refreshes while
            you use the app. Your session can end sooner, for example when you
            sign out or a new demo replaces it. Revoking a session is best
            effort: a short-lived sign-in token already issued stays valid until
            it expires (about an hour).
          </li>
          <li>
            <strong>Your last-visited group</strong>: a cookie holding the id of
            the group you opened most recently in this browser, so your next
            sign-in opens it. Only the server can read it. It expires 180 days
            after your last group visit, and it stays when you sign out, since
            signing back in is when it&apos;s used. It only ever opens a group
            the person signing in can already see; for anyone else it does
            nothing. Clearing your cookies removes it.
          </li>
          <li>
            <strong>Your theme</strong> (light or dark), if you choose one, is
            kept in local storage.
          </li>
          <li>
            <strong>A demo marker</strong> in session storage tells the demo
            page whether you started the demo in this browser session, so it
            knows whether to offer <strong>Continue</strong> or a new demo
            first.
          </li>
        </ul>
        <p>We set no advertising or analytics cookies.</p>
      </Section>

      {/* Provider on in prod (docs/m0-checklist.md batch B, check 3). The
          button and guest linking ship behind googleSignInAvailable (#18 part
          B); the scopes stay email + profile (Supabase's defaults). */}
      <Section id="google" title="Google sign-in">
        {googleOn ? (
          <p>
            You can sign in with Google, using our sign-in provider, Supabase.
            We ask Google only for your email address and basic profile. Google
            then shares a stable account identifier, your email address and
            whether it&apos;s verified, your name and a link to your profile
            picture, and Supabase stores them with your account. We don&apos;t
            get your Google password or access to anything else in your Google
            account.
          </p>
        ) : (
          <p>
            Google sign-in is switched on with our sign-in provider, Supabase.
            The <strong>Sign in with Google</strong> button isn&apos;t in the
            app yet. If you sign in with Google, we ask Google only for your
            email address and basic profile. Google then shares a stable account
            identifier, your email address and whether it&apos;s verified, your
            name and a link to your profile picture, and Supabase stores them
            with your account. We don&apos;t get your Google password or access
            to anything else in your Google account.
          </p>
        )}
        {googleOn ? (
          <p>
            As a guest, <strong>Save with Google</strong> adds your Google
            account to the guest account: everything in the demo stays, under
            the same account, and the same Google details are stored. A Google
            account that already has an account here, or whose email address
            does, can&apos;t save a demo: the two are never merged, and the
            guest stays as it was.
          </p>
        ) : (
          <p>
            Linking Google to an existing guest account isn&apos;t available
            through the app yet.
          </p>
        )}
      </Section>

      <Section id="turnstile" title="Bot protection (Cloudflare Turnstile)">
        <p>
          Starting a guest session, signing up, signing in and resetting a
          password are protected by Cloudflare Turnstile, which checks that a
          real browser is making the request, usually without showing you
          anything. To do that, Cloudflare processes signals such as your IP
          address and browser and connection (TLS) characteristics. Cloudflare
          handles this data under its own terms: see{' '}
          <External href={ADDENDUM_URL}>
            Cloudflare&apos;s Turnstile Privacy Addendum
          </External>
          .
        </p>
      </Section>

      {/* #28: matches delete_account_data and the delete-account action. */}
      <Section id="delete" title="Deleting your account">
        <p>
          You can{' '}
          <Link href="/settings/delete-account">delete your account</Link> from
          your settings. If your last sign-in was more than 10 minutes ago, we
          ask you to sign in again first. Before you confirm, the page lists
          what happens to each group you own.
        </p>
        <ul>
          <li>
            <strong>Deleted:</strong> your sign-in, your email address (also
            where a group owner added it for you), your settings, and your
            membership of every group.
          </li>
          <li>
            <strong>Kept:</strong> your name stays in the groups you were in,
            marked &ldquo;(deleted account)&rdquo;, together with the expenses
            and settlements you shared. They&apos;re part of the other
            members&apos; records, and without them their balances wouldn&apos;t
            still add up.
          </li>
          <li>
            <strong>Groups you own:</strong> ownership passes to the member who
            joined it first among the others who are still in the group and have
            their own account (not a guest). If there&apos;s no such member, the
            group is deleted with all its records, even if it&apos;s not
            settled.
          </li>
        </ul>
        <p>
          Guest accounts can&apos;t be deleted from the app yet: guest deletion
          is on request. Email <Mail /> and we&apos;ll handle it by hand.
        </p>
      </Section>

      <Section id="bases" title="Why we use your data (legal bases)">
        <ul>
          <li>
            <strong>To run the service you asked for</strong> (your account,
            guest demo, groups and records, sign-in and account emails):
            performance of our contract with you.
          </li>
          <li>
            <strong>To keep the service secure and working</strong> (bot
            protection, request logs, preventing abuse): our legitimate
            interests in protecting the service and its users.
          </li>
          <li>
            <strong>To answer your requests</strong> and meet legal obligations:
            our legal obligations, or our legitimate interest in answering you.
          </li>
        </ul>
      </Section>

      <Section id="retention" title="How long we keep it">
        <ul>
          <li>
            <strong>Your account:</strong> until it&apos;s deleted (see above).
          </li>
          <li>
            <strong>Guest accounts:</strong> no automatic deletion. Guest
            records are kept until we delete them after a verified request, or
            until the project is shut down.
          </li>
          <li>
            <strong>Shared records:</strong> for as long as the group exists,
            because they&apos;re part of every member&apos;s record of the
            group.
          </li>
          <li>
            <strong>Request logs:</strong> on our current plans, Supabase keeps
            API and database logs for 1 day and auth audit logs for 24 hours (
            <External href="https://supabase.com/pricing">
              Supabase&apos;s schedule
            </External>
            ), and Vercel keeps runtime logs for 1 hour (
            <External href="https://vercel.com/docs/limits">
              Vercel&apos;s schedule
            </External>
            ).
          </li>
          <li>
            <strong>Emails you send us:</strong> as long as needed to handle
            your request.
          </li>
        </ul>
      </Section>

      <Section id="requests" title="Your requests and rights">
        <p>
          You can ask to access, correct or delete your data, to restrict how we
          use it, to object to our use of it based on legitimate interests, and
          to receive the data you gave us in a portable format. Email <Mail />.
          That includes a guest account you&apos;ve lost access to: tell us
          roughly when you used it and what you entered. Guest accounts have no
          email address, so we may not be able to find yours.
        </p>
        <p>
          You can also complain to a data protection supervisory authority, for
          example the one where you live or work.
        </p>
      </Section>

      <Section id="processors" title="Who processes your data">
        <p>These services run Expense Splitter:</p>
        <ul>
          <li>
            <strong>Supabase:</strong> database and sign-in.
          </li>
          <li>
            <strong>Vercel:</strong> website hosting.
          </li>
          <li>
            <strong>Cloudflare:</strong> Turnstile bot protection.
          </li>
          <li>
            <strong>Google:</strong> sign-in, if you use it.
          </li>
          <li>
            <strong>Forward Email:</strong> account emails, such as confirming
            your address.
          </li>
        </ul>
        <p>
          Automatic exchange rates from ExchangeRate-API are planned. We&apos;ll
          only request rates from it and send it nothing about you.
        </p>
      </Section>

      {/* Regions: Supabase project eu-west-1; vercel.json "regions": ["dub1"]
          (Hobby allows one region). Routing middleware (proxy.ts) isn't bound
          by the function region (vercel.com/docs/functions/configuring-
          functions/region). Keep both in step with this text. */}
      <Section id="regions" title="Where your data is">
        <ul>
          <li>
            <strong>Database and sign-in:</strong> Supabase, in the EU
            (Ireland).
          </li>
          <li>
            <strong>Application functions</strong> run on Vercel in the EU
            (Dublin, Ireland).
          </li>
          <li>
            <strong>Request routing:</strong> Vercel&apos;s routing layer, which
            reads and refreshes your session cookie, runs independently of that
            region, so it may process your requests outside the EU.
          </li>
          <li>
            <strong>Pages and static files</strong> are served through
            Vercel&apos;s global network, so your request may first reach a
            server near you, inside or outside the EU.
          </li>
        </ul>
      </Section>

      {/* Safeguards quoted from each provider's own terms (checked
          2026-12-15). Vercel's DPA covers Pro and Enterprise only, so on
          Hobby its Privacy Notice applies. Don't name a safeguard a
          provider's document doesn't. */}
      <Section id="transfers" title="Transfers outside the EU">
        <p>
          Some of these providers, or their own subprocessors, may process data
          outside the EU, mainly in the United States:
        </p>
        <ul>
          <li>
            <strong>Vercel:</strong> its{' '}
            <External href="https://vercel.com/legal/privacy-notice">
              Privacy Notice
            </External>{' '}
            says it complies with the EU-U.S. Data Privacy Framework and uses
            standard contractual clauses or other appropriate legal mechanisms.
          </li>
          <li>
            <strong>Supabase:</strong> standard contractual clauses, under its{' '}
            <External href="https://supabase.com/legal/dpa">
              Data Processing Addendum
            </External>
            .
          </li>
          <li>
            <strong>Forward Email:</strong> Forward Email&apos;s published{' '}
            <External href="https://forwardemail.net/en/dpa">
              Data Processing Agreement
            </External>{' '}
            provides for the EEA standard contractual clauses.
          </li>
          <li>
            <strong>Cloudflare:</strong> the EU standard contractual clauses and
            the Data Privacy Framework, under its{' '}
            <External href="https://www.cloudflare.com/cloudflare-customer-dpa/">
              customer DPA
            </External>
            .
          </li>
          <li>
            <strong>Google</strong> (sign-in only): Google states it relies on
            the EU-U.S. Data Privacy Framework and, where required, standard
            contractual clauses (
            <External href="https://policies.google.com/privacy/frameworks">
              Google&apos;s data transfer frameworks
            </External>
            ).
          </li>
        </ul>
      </Section>

      <Section id="contact" title="Contact">
        <p>
          Expense Splitter is run by {OPERATOR}, who decides how your data is
          used (the data controller). Email <Mail /> about anything on this
          page.
        </p>
      </Section>

      <p className="mt-12">
        <Link
          href="/"
          className="font-semibold text-accent underline underline-offset-4 hover:text-accent-hover"
        >
          Back to Expense Splitter
        </Link>
      </p>
    </main>
  )
}
