import type { MetadataRoute } from 'next'
import { PRODUCTION_ORIGIN } from '@/lib/auth/redirect'

// Public pages only. /guest is left out on purpose: it creates anonymous
// sessions, so it is noindex (crawlable, so the noindex is seen).
const PATHS = ['/', '/privacy', '/sign-in', '/sign-up']

export default function sitemap(): MetadataRoute.Sitemap {
  return PATHS.map((path) => ({ url: new URL(path, PRODUCTION_ORIGIN).href }))
}
