import type { Metadata } from 'next'
import { manrope, plexMono } from './fonts'
import './globals.css'

export const metadata: Metadata = {
  title: 'Expense Splitter',
  description: 'Split expenses. Settle up. Stay friends.',
}

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" className={`${manrope.variable} ${plexMono.variable}`}>
      <body>{children}</body>
    </html>
  )
}
