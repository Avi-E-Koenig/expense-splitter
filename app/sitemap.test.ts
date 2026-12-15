// @vitest-environment node
import sitemap from './sitemap'

it('lists the public pages on the canonical origin, without /guest', () => {
  expect(sitemap().map((e) => e.url)).toEqual([
    'https://split.avi-koenig.dev/',
    'https://split.avi-koenig.dev/privacy',
    'https://split.avi-koenig.dev/sign-in',
    'https://split.avi-koenig.dev/sign-up',
  ])
})
