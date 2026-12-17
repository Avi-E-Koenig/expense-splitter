import { SUPPORTED_CURRENCIES } from './currencies'
import { parseAmount } from './decimal'
import { amountExample, amountExampleMessage } from './example'

describe('amountExample', () => {
  it.each([
    ['JPY', '1250'],
    ['USD', '12.50'],
    ['KWD', '12.500'],
  ] as const)('%s → %s', (currency, example) => {
    expect(amountExample(currency)).toBe(example)
    expect(amountExampleMessage(currency)).toBe(
      `Enter an amount like ${example}.`,
    )
  })

  it.each(SUPPORTED_CURRENCIES)('is a valid %s amount', (currency) => {
    expect(parseAmount(amountExample(currency), currency) > 0n).toBe(true)
  })
})
