// The demo page creates anonymous sessions: crawlers must not index it.
import { metadata } from './page'

it('asks crawlers not to index or follow /guest', () => {
  expect(metadata.robots).toEqual({ index: false, follow: false })
})
