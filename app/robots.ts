import type { MetadataRoute } from 'next'
import { PRODUCTION_ORIGIN } from '@/lib/auth/redirect'
import { vercelEnvOf } from '@/lib/deploy-env'

type Env = Record<string, string | undefined>

/**
 * Production lets crawlers in, except routes that are private (/groups,
 * /api, /auth) or test-only (/e2e-fixtures). /guest is NOT disallowed: a
 * crawler that can't fetch it never sees its noindex meta and may index
 * the URL from links. It is noindex and left out of the sitemap instead.
 * Every other build keeps crawlers out: previews also sit behind Vercel
 * Deployment Protection (302 to SSO, X-Robots-Tag: noindex).
 */
export function robotsFor(env: Env): MetadataRoute.Robots {
  if (vercelEnvOf(env) !== 'production') {
    return { rules: { userAgent: '*', disallow: '/' } }
  }
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/api/', '/auth/', '/groups/', '/e2e-fixtures/'],
    },
    sitemap: `${PRODUCTION_ORIGIN}/sitemap.xml`,
  }
}

export default function robots(): MetadataRoute.Robots {
  return robotsFor(process.env)
}
