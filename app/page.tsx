import {
  ArrowRight,
  Coins,
  Globe,
  ShieldCheck,
  Split,
  UserRound,
  type LucideIcon,
} from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { ProductShot } from './_landing/product-shot'

export const metadata: Metadata = {
  title: 'Expense Splitter: split expenses, settle up, stay friends',
  description:
    'Track shared costs in multiple currencies, split them exactly, and settle up in fewer payments. Try it as a guest, no sign-up needed.',
}

type Feature = { icon: LucideIcon; title: string; body: string }

const FEATURES: Feature[] = [
  {
    icon: Globe,
    title: 'Multiple currencies, one balance',
    body: 'Log a ryokan in yen and a rail pass in dollars. Each expense keeps its original amount and shows what it is in your group’s currency.',
  },
  {
    icon: Split,
    title: 'Splits that add up exactly',
    body: 'Equal, exact, percentage or shares. Remainders go somewhere predictable, and the form tells you before you save if the split is off.',
  },
  {
    icon: Coins,
    title: 'Settle up in fewer payments',
    body: 'See who owes whom, then suggested settlements that clear the group in fewer payments. Record a full or partial payment.',
  },
  {
    icon: UserRound,
    title: 'Try it with sample data',
    body: 'Explore five sample groups as a guest, from a trip abroad to a shared flat. No email address needed.',
  },
]

// No prefetch for the auth entry points: /guest starts an anonymous session,
// so it must only run when someone clicks, never because the link scrolled
// into view. /sign-up and /sign-in follow suit until their routes exist
// (#7, #17); prefetching a missing route logs a 404 on every visit.

// Shared by both hero CTAs so they're the same size: the spec asks for two
// equally prominent entry points, not a primary and a hidden one.
const CTA =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-5 font-semibold motion-safe:transition-colors'

export default function Home() {
  return (
    <>
      <main>
        <section
          aria-labelledby="hero-title"
          className="mx-auto grid max-w-page grid-cols-1 items-center gap-12 px-4 pt-16 pb-20 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)] lg:gap-16 lg:pt-24"
        >
          <div>
            <p className="font-mono text-sm font-medium tracking-wide text-accent uppercase">
              Shared expenses, done precisely
            </p>
            <h1
              id="hero-title"
              className="mt-4 text-3xl font-extrabold text-balance wrap-break-word"
            >
              Split expenses. Settle up. Stay friends.
            </h1>
            <p className="mt-5 max-w-content text-lg font-regular text-text-secondary">
              Track who paid for what across trips, flats and team lunches, in
              multiple currencies. Expense Splitter keeps every balance exact
              and suggests settlements that clear the group in fewer payments.
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Link
                href="/guest"
                prefetch={false}
                className={`${CTA} bg-accent text-white hover:bg-accent-hover dark:text-bg-primary`}
              >
                Try as guest
                <ArrowRight aria-hidden className="size-5" strokeWidth={1.75} />
              </Link>
              <Link
                href="/sign-up"
                prefetch={false}
                className={`${CTA} border border-border bg-surface text-text-primary hover:bg-bg-tertiary`}
              >
                Sign up
              </Link>
            </div>
            <p className="mt-4 text-sm text-text-tertiary">
              No sign-up for the demo.{' '}
              <>
                Already have an account?{' '}
                <Link
                  href="/sign-in"
                  prefetch={false}
                  className="font-semibold text-accent underline-offset-4 hover:underline"
                >
                  Sign in
                </Link>
              </>
            </p>
          </div>
          <ProductShot />
        </section>

        <section
          aria-labelledby="features-title"
          className="border-t border-border-subtle bg-bg-secondary"
        >
          <div className="mx-auto max-w-page px-4 py-16 sm:px-6 lg:py-20">
            <h2 id="features-title" className="text-2xl font-bold">
              Why Expense Splitter
            </h2>
            <ul
              aria-label="Features"
              className="mt-10 grid gap-px overflow-hidden rounded-lg border border-border bg-border wrap-break-word sm:grid-cols-2 lg:grid-cols-4"
            >
              {FEATURES.map(({ icon: Icon, title, body }) => (
                <li key={title} className="bg-surface p-6">
                  <span className="inline-flex size-10 items-center justify-center rounded-md bg-accent-subtle text-accent">
                    <Icon aria-hidden className="size-5" strokeWidth={1.75} />
                  </span>
                  <h3 className="mt-4 text-lg font-semibold">{title}</h3>
                  <p className="mt-2 text-text-secondary">{body}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section
          aria-labelledby="trust-title"
          className="mx-auto flex max-w-page flex-col gap-4 px-4 py-16 sm:flex-row sm:items-start sm:px-6"
        >
          <ShieldCheck
            aria-hidden
            className="size-6 shrink-0 text-success"
            strokeWidth={1.75}
          />
          <div>
            <h2 id="trust-title" className="text-lg font-semibold">
              Your data, plainly
            </h2>
            <p className="mt-2 max-w-content text-text-secondary">
              No ads, no advertising or behavioural analytics, and we don&apos;t
              sell your data. The privacy page sets out what we store, who
              processes it and how to reach us.
            </p>
            <Link
              href="/privacy"
              className="mt-3 inline-flex min-h-11 items-center gap-1 font-semibold text-accent underline-offset-4 hover:underline"
            >
              Read the privacy page
              <ArrowRight aria-hidden className="size-4" strokeWidth={1.75} />
            </Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-border-subtle">
        <div className="mx-auto flex max-w-page flex-col gap-2 px-4 py-6 text-sm text-text-tertiary sm:flex-row sm:justify-between sm:px-6">
          <p>
            A{' '}
            <a
              href="https://www.frontendmentor.io"
              className="underline underline-offset-4 hover:text-text-primary"
            >
              Frontend Mentor
            </a>{' '}
            product challenge.
          </p>
          <Link
            href="/privacy"
            className="underline underline-offset-4 hover:text-text-primary"
          >
            Privacy
          </Link>
        </div>
      </footer>
    </>
  )
}
