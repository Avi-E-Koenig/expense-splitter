import { rootMetadata, SITE_NAME } from './seo'

it('resolves relative metadata URLs against the canonical origin', () => {
  expect(String(rootMetadata.metadataBase)).toBe(
    'https://split.avi-koenig.dev/',
  )
})

it('sets site-wide Open Graph and Twitter defaults', () => {
  expect(rootMetadata.openGraph).toMatchObject({
    type: 'website',
    siteName: SITE_NAME,
    locale: 'en',
  })
  expect(rootMetadata.twitter).toMatchObject({ card: 'summary_large_image' })
})
