import {
  arrayOf,
  authSession,
  body,
  nullable,
  num,
  obj,
  optional,
  str,
  valid,
} from './body'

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
      new Error('ok: HTTP 400, expected 200: P0001 no'),
    )
  })

  it('an unexpected status shows only a string code and message', () => {
    const secret = 'eyJ-secret-token'
    for (const b of [
      { code: 'P0001', access_token: secret, details: secret },
      { code: 7, message: { token: secret } },
      secret,
      [secret],
      null,
    ]) {
      const res = { status: 500, body: b }
      let message = ''
      try {
        body('ok', res, preview)
      } catch (e) {
        message = (e as Error).message
      }
      expect(message).toMatch(/^ok: HTTP 500, expected 200/)
      expect(message).not.toContain(secret)
    }
  })

  it('an unexpected status shows code and message only as a pair', () => {
    const secret = 'eyJ-secret-token'
    for (const b of [
      { message: secret },
      { code: 'P0001' },
      { code: 7, message: secret },
      { code: 'P0001', message: 7 },
    ]) {
      expect(() => body('ok', { status: 500, body: b }, preview)).toThrow(
        new Error('ok: HTTP 500, expected 200'),
      )
    }
  })

  it('authSession needs a non-empty token and user id', () => {
    const ok = { access_token: 't', user: { id: 'u' } }
    expect(authSession(ok)).toBe(true)
    for (const [bad, problem] of [
      [{ ...ok, access_token: '' }, 'body.access_token is an empty string'],
      [{ ...ok, user: { id: '' } }, 'body.user.id is an empty string'],
    ] as const) {
      expect(() => valid('session', bad, authSession)).toThrow(
        new Error(`session: malformed response: ${problem}`),
      )
    }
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
