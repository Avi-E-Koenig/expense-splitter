// @vitest-environment node
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server'
import { config } from './proxy'

const matches = (path: string) =>
  unstable_doesMiddlewareMatch({ config, url: `https://example.test${path}` })

// Static, public routes must not reach the session proxy: a request that
// carries Supabase cookies would trigger an auth refresh and no-store
// headers on an image that should be cached.
it.each([
  '/opengraph-image',
  '/opengraph-image?83a541c97c8ff3eb',
  '/twitter-image',
  '/twitter-image?83a541c97c8ff3eb',
  '/robots.txt',
  '/sitemap.xml',
  '/favicon.ico',
  '/icon.svg',
  '/api/health',
  '/api/fx/refresh',
  '/api/fx/refresh?check=1',
])('skips %s', (path) => {
  expect(matches(path)).toBe(false)
})

it.each([
  '/',
  '/privacy',
  '/guest',
  '/groups/abc',
  '/sign-in',
  '/auth/confirm',
  // The exclusion is the api/fx/ folder only, not every path starting so.
  '/api/fxx',
])('runs on %s', (path) => {
  expect(matches(path)).toBe(true)
})
