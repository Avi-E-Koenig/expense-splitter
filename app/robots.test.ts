// @vitest-environment node
import { robotsFor } from './robots'

it('lets crawlers into production, except private and session-creating routes', () => {
  expect(robotsFor({ VERCEL: '1', VERCEL_ENV: 'production' })).toEqual({
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/api/', '/auth/', '/groups/', '/guest', '/e2e-fixtures/'],
    },
    sitemap: 'https://split.avi-koenig.dev/sitemap.xml',
  })
})

it.each([
  ['preview', { VERCEL: '1', VERCEL_ENV: 'preview' }],
  ['development', { VERCEL: '1', VERCEL_ENV: 'development' }],
  ['local', {}],
  ['unknown', { VERCEL: '1' }],
])('keeps every crawler out of %s', (_, env) => {
  expect(robotsFor(env)).toEqual({ rules: { userAgent: '*', disallow: '/' } })
})
