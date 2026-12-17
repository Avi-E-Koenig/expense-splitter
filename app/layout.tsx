import type { Metadata } from 'next'
import Link from 'next/link'
import { Suspense } from 'react'
import { AuthNav, AuthNavPlaceholder } from '@/components/auth/auth-nav'
import { HashError } from '@/components/hash-error'
import { ThemeToggle } from '@/components/theme-toggle'
import { rootMetadata } from '@/lib/seo'
import { THEME_SCRIPT } from '@/lib/theme'
import { manrope, plexMono } from './fonts'
import './globals.css'

export const metadata: Metadata = rootMetadata

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    // The inline script may add data-theme before React hydrates, so the
    // attribute on <html> is expected to differ from the server's.
    <html
      lang="en"
      className={`${manrope.variable} ${plexMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <a
          href="#content"
          className="sr-only rounded-md bg-surface font-semibold focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:px-4 focus:py-2.5"
        >
          Skip to content
        </a>
        <header className="border-b border-border-subtle">
          {/* Wraps, not overflows, when narrow or with large text (WCAG 1.4.10). */}
          <div className="mx-auto flex max-w-page flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3">
            <Link
              href="/"
              className="inline-flex min-h-11 items-center font-bold"
            >
              Expense Splitter
            </Link>
            <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
              <nav aria-label="Account">
                <Suspense fallback={<AuthNavPlaceholder />}>
                  <AuthNav />
                </Suspense>
              </nav>
              <ThemeToggle />
            </div>
          </div>
        </header>
        <HashError />
        {/* The skip link's target; -1 so it takes focus without a tab stop. */}
        <div id="content" tabIndex={-1} className="outline-none">
          {children}
        </div>
      </body>
    </html>
  )
}
