import type { Metadata } from 'next'
import Link from 'next/link'
import type { ReactNode } from 'react'

export const metadata: Metadata = {
  title: 'Privacy · Expense Splitter',
  description:
    'What Expense Splitter stores, who processes it, how long guest data is kept and what happens when you delete your account.',
}

// Every statement here must match what the app does. Claims marked
// TODO-verify depend on behaviour that isn't built yet; the PR for #21 lists
// them so they're checked against the implementation before #21 closes.

const LAST_UPDATED = '15 December 2026'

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
  return (
    <main className="mx-auto max-w-content px-4 pt-12 pb-20 sm:px-6">
      <h1 className="text-2xl font-extrabold">Privacy</h1>
      <p className="mt-2 font-mono text-sm text-text-tertiary">
        Last updated <time dateTime="2026-12-15">{LAST_UPDATED}</time>
      </p>
      <p className="mt-6 text-lg text-text-secondary">
        Expense Splitter is a portfolio project that works like a real product.
        It keeps only what it needs to split expenses between people, shows no
        ads, runs no analytics or tracking, and never sells or shares your data
        for marketing.
      </p>

      <Section id="store" title="What we store">
        <ul>
          <li>
            <strong>Your account:</strong> your email address, a hashed password
            if you sign up with one, and the display name you choose.
          </li>
          <li>
            <strong>What you enter:</strong> groups, members (by name, and
            optionally an email so a registered person can be linked), expenses,
            splits, settlements, categories and exchange rates.
          </li>
          <li>
            <strong>Change history:</strong> who created or last changed an
            expense and when, so a group can see what happened.
          </li>
          {/* TODO-verify: log contents and retention for each provider. */}
          <li>
            <strong>Request logs:</strong> like most websites, our hosting and
            sign-in providers keep short-lived technical logs of requests,
            including IP address and browser type, to run and secure the
            service.
          </li>
        </ul>
        <p>
          A member&apos;s email is only used to link them to their own account,
          and only once they have verified it. Adding someone by email never
          tells you whether they already have an account.
        </p>
      </Section>

      {/* TODO-verify(#7, #25): retention and the session marker. */}
      <Section id="guest" title="Guest mode">
        <p>
          <strong>Try as guest</strong> creates an anonymous account with no
          email and fills it with sample groups. Your changes are saved to our
          database, like any other account.
        </p>
        <p>
          <strong>Closing the browser does not delete your guest data.</strong>{' '}
          A new browser session starts a fresh demo, and the previous
          guest&apos;s data stays in our database. It has no email or name
          attached, and you can&apos;t get back to it, but it isn&apos;t
          automatically erased.
        </p>
        <p>
          If you create an account while you&apos;re a guest, the same account
          becomes yours and keeps everything you&apos;ve changed.
        </p>
      </Section>

      {/* TODO-verify(#7): Supabase auth cookie names and lifetime. */}
      <Section id="storage" title="Browser storage and cookies">
        <p>We only store what the app needs to work:</p>
        <ul>
          <li>
            <strong>Sign-in cookies</strong> that keep you signed in, as a guest
            or with an account.
          </li>
          <li>
            <strong>Your theme</strong> (light or dark), if you choose one, in
            local storage.
          </li>
          <li>
            <strong>A demo marker</strong> in session storage, so refreshing the
            page keeps your guest progress while a new browser session starts
            fresh.
          </li>
        </ul>
        <p>No advertising or analytics cookies are set.</p>
      </Section>

      {/* TODO-verify(#17): requested scopes and stored fields. */}
      <Section id="google" title="Google sign-in">
        <p>
          If you choose <strong>Continue with Google</strong>, Google tells us
          your email address, your name and a link to your profile picture, and
          confirms that you own the address. We don&apos;t get your Google
          password or access to anything else in your Google account.
        </p>
        <p>
          A guest who signs in with Google keeps their guest data. If that
          Google account is already registered with us, the two are not merged,
          and you&apos;ll see a message instead.
        </p>
      </Section>

      <Section id="turnstile" title="Bot protection (Cloudflare Turnstile)">
        <p>
          Starting a guest session and signing up are protected by Cloudflare
          Turnstile, which checks that a real browser is making the request,
          usually without showing you anything. To do that, Cloudflare processes
          information about your browser and device. Cloudflare handles this
          data under its own terms: see{' '}
          <External href={ADDENDUM_URL}>
            Cloudflare&apos;s Turnstile Privacy Addendum
          </External>
          .
        </p>
      </Section>

      {/* TODO-verify(#28): the deletion flow and what survives it. */}
      <Section id="delete" title="Deleting your account">
        <p>
          You can delete your account at any time from settings. Before you
          confirm, you&apos;ll see which groups are affected. Once deleted, you
          can no longer sign in, and your email address and profile are removed.
        </p>
        <p>
          <strong>Shared history is kept.</strong> Expenses and settlements you
          were part of also belong to the other people in the group, so deleting
          your account doesn&apos;t rewrite their records. Your member entries
          in those groups keep only your display name, with no email or link to
          an account.
        </p>
        <ul>
          <li>
            Groups you own pass to the longest-standing other member who has an
            account.
          </li>
          <li>
            If nobody else in a group has an account, the group and its records
            are deleted.
          </li>
        </ul>
      </Section>

      {/* TODO-verify: hosting regions are deliberately not stated yet. */}
      <Section id="processors" title="Who processes your data">
        <p>
          These services run Expense Splitter. Each one only receives what it
          needs to do its job:
        </p>
        <ul>
          <li>
            <strong>Supabase:</strong> database and sign-in. Stores everything
            listed above.
          </li>
          <li>
            <strong>Vercel:</strong> hosts the website and handles each request.
          </li>
          <li>
            <strong>Cloudflare:</strong> Turnstile bot protection.
          </li>
          <li>
            <strong>Google:</strong> only if you use Google sign-in.
          </li>
          <li>
            <strong>Forward Email:</strong> sends account emails (confirming
            your address, resetting your password).
          </li>
        </ul>
        <p>
          Exchange rates come from ExchangeRate-API, which receives no personal
          data: we request rates, not anything about you.
        </p>
      </Section>

      {/* TODO-verify: a private contact address (Avi to choose). */}
      <Section id="contact" title="Contact">
        <p>
          Questions about this page, or a request about your data? Open an issue
          on the{' '}
          <External href="https://github.com/Avi-E-Koenig/expense-splitter/issues">
            project&apos;s GitHub repository
          </External>
          . Please don&apos;t include personal details in a public issue; say
          how to reach you and we&apos;ll follow up privately.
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
