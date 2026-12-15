import type { Metadata } from 'next'
import { ThemeToggle } from '@/components/theme-toggle'
import { THEME_SCRIPT } from '@/lib/theme'
import { manrope, plexMono } from './fonts'
import './globals.css'

export const metadata: Metadata = {
  title: 'Expense Splitter',
  description: 'Split expenses. Settle up. Stay friends.',
}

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
        <header className="border-b border-border-subtle">
          <div className="mx-auto flex max-w-page items-center justify-between px-4 py-3">
            <span className="font-bold">Expense Splitter</span>
            <ThemeToggle />
          </div>
        </header>
        {children}
      </body>
    </html>
  )
}
