// @vitest-environment node
import { formatMoney, formatters } from './format'
import { formatterCache } from './formatter-cache'

describe('formatterCache', () => {
  it("keeps the app's own locales, and at most `limit` others", () => {
    const cache = formatterCache<number>(3)
    let made = 0
    const make = () => ++made
    for (const l of ['en-US', 'de-DE', 'fr-FR', 'de-CH', undefined])
      cache.get(l, 'k', make)
    for (let i = 0; i < 10; i++) cache.get(`it-IT-${i}`, 'k', make)
    expect(cache.size).toEqual({ known: 5, other: 3 })
    // The known ones are still cached: nothing new is made.
    const before = made
    cache.get('de-DE', 'k', make)
    expect(made).toBe(before)
  })

  it('evicts the least recently used other locale', () => {
    const cache = formatterCache<string>(2)
    cache.get('it', 'k', () => 'it')
    cache.get('es', 'k', () => 'es')
    cache.get('it', 'k', () => 'it again') // a hit: now the newest
    cache.get('pt', 'k', () => 'pt') // evicts es
    expect(cache.get('it', 'k', () => 'remade')).toBe('it')
    expect(cache.get('es', 'k', () => 'remade')).toBe('remade')
  })

  it("formatMoney's cache stays bounded however many locales it sees", () => {
    for (let i = 0; i < 300; i++)
      formatMoney(100n, 'USD', `en-US-x-${i.toString(36)}`)
    expect(formatters.size.other).toBeLessThanOrEqual(64)
  })
})
