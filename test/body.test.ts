import { arrayOf, body, nullable, num, obj, optional, str, valid } from './body'

const preview = obj({
  rate: str,
  epoch: num,
  snapshot_id: nullable(str),
  version: optional(num),
  balances: arrayOf(obj({ member_id: str, new_net_minor: str })),
})

const good = {
  rate: '0.8',
  epoch: 1,
  snapshot_id: null,
  balances: [{ member_id: 'm1', new_net_minor: '-100', extra: true }],
}

describe('body', () => {
  it('returns a well-formed 200 body as is', () => {
    const res = { status: 200, body: good }
    expect(body('ok', res, preview)).toBe(good)
  })

  it.each([
    [{ ...good, rate: undefined }, 'body.rate is missing'],
    [{ ...good, rate: 0.8 }, 'body.rate is number, expected string'],
    [
      { ...good, snapshot_id: 7 },
      'body.snapshot_id is number, expected string',
    ],
    [{ ...good, version: '2' }, 'body.version is string, expected number'],
    [{ ...good, balances: {} }, 'body.balances is object, expected array'],
    [
      { ...good, balances: [...good.balances, { member_id: 'm2' }] },
      'body.balances[1].new_net_minor is missing',
    ],
    [null, 'body is null, expected object'],
    ['oops', 'body is string, expected object'],
  ])(
    'rejects a malformed 200, naming the helper and the field (%#)',
    (malformed, problem) => {
      const res = { status: 200, body: JSON.parse(JSON.stringify(malformed)) }
      expect(() => body('ok', res, preview)).toThrow(
        new Error(`ok: malformed response: ${problem}`),
      )
    },
  )

  it('never echoes a malformed value (a body can hold tokens)', () => {
    const res = { status: 200, body: { ...good, rate: { token: 'secret' } } }
    expect(() => body('ok', res, preview)).toThrow(
      /^ok: malformed response: body\.rate is object, expected string$/,
    )
  })

  it('rejects an unexpected status before looking at the body', () => {
    const res = { status: 400, body: { code: 'P0001', message: 'no' } }
    expect(() => body('ok', res, preview)).toThrow(
      'ok: HTTP 400, expected 200: {"code":"P0001","message":"no"}',
    )
  })

  it('valid() narrows a bare value', () => {
    expect(valid('rows', [{ id: 'a' }], arrayOf(obj({ id: str })))).toEqual([
      { id: 'a' },
    ])
    expect(() => valid('rows', [{ id: 1 }], arrayOf(obj({ id: str })))).toThrow(
      'rows: malformed response: body[0].id is number, expected string',
    )
  })
})
