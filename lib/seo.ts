import type { Metadata } from 'next'
import { PRODUCTION_ORIGIN } from '@/lib/auth/redirect'

export const SITE_NAME = 'Expense Splitter'

const OPEN_GRAPH = {
  type: 'website',
  siteName: SITE_NAME,
  locale: 'en',
} as const
const TWITTER = { card: 'summary_large_image' } as const

/**
 * Root metadata. metadataBase makes relative URLs (canonical, og:url, the
 * generated og:image) absolute on the canonical origin, also on previews,
 * which are noindex anyway (app/robots.ts).
 */
export const rootMetadata: Metadata = {
  metadataBase: new URL(PRODUCTION_ORIGIN),
  title: SITE_NAME,
  description: 'Split expenses. Settle up. Stay friends.',
  openGraph: OPEN_GRAPH,
  twitter: TWITTER,
}

/**
 * A page's canonical URL and link-preview fields. A page's openGraph and
 * twitter objects replace the layout's rather than merging with them, so
 * the site-wide fields are repeated here.
 */
export function sharing({
  path,
  title,
  description,
}: {
  path: string
  title: string
  description: string
}): Pick<Metadata, 'alternates' | 'openGraph' | 'twitter'> {
  return {
    alternates: { canonical: path },
    openGraph: { ...OPEN_GRAPH, url: path, title, description },
    twitter: { ...TWITTER, title, description },
  }
}
