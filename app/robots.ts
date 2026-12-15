import type { MetadataRoute } from 'next'
import { PRODUCTION_ORIGIN } from '@/lib/auth/redirect'
import { vercelEnvOf } from '@/lib/deploy-env'

type Env = Record<string, string | undefined>

/**
 * Production lets crawlers in, except routes that are private (/groups,
 * /api, /auth), test-only (/e2e-fixtures) or that create an anonymous
 * session (/guest). Every other build (previews, local) keeps them out:
 * a preview must never be indexed.
 */
export function robotsFor(env: Env): MetadataRoute.Robots {
  if (vercelEnvOf(env) !== 'production') {
    return { rules: { userAgent: '*', disallow: '/' } }
  }
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/api/', '/auth/', '/groups/', '/guest', '/e2e-fixtures/'],
    },
    sitemap: `${PRODUCTION_ORIGIN}/sitemap.xml`,
  }
}

export default function robots(): MetadataRoute.Robots {
  return robotsFor(process.env)
}
