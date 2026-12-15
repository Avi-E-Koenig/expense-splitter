// @vitest-environment node
import { encodeCell, guardFormula, toCsv, UTF8_BOM } from './csv'

describe('guardFormula', () => {
  it.each([
    ['=SUM(A1)', "'=SUM(A1)"],
    ['+1', "'+1"],
    ['-1', "'-1"],
    ['@cmd', "'@cmd"],
    ['\tx', "'\tx"],
    ['\rx', "'\rx"],
    ['\nx', "'\nx"],
    ['＝1+1', "'＝1+1"],
    ['＋1', "'＋1"],
    ['－1', "'－1"],
    ['＠x', "'＠x"],
  ])('neutralises a leading trigger: %j', (input, expected) => {
    expect(guardFormula(input)).toBe(expected)
  })

  it.each(['plain', '12.50', 'a=b', 'x-1', '', ' =1'])(
    'leaves %j alone',
    (input) => {
      expect(guardFormula(input)).toBe(input)
    },
  )
})

describe('encodeCell', () => {
  it('leaves a plain value unquoted', () => {
    expect(encodeCell('Groceries')).toBe('Groceries')
    expect(encodeCell('')).toBe('')
  })

  it('quotes a value with a comma, quote, CR or LF and doubles quotes', () => {
    expect(encodeCell('a,b')).toBe('"a,b"')
    expect(encodeCell('say "hi"')).toBe('"say ""hi"""')
    expect(encodeCell('line1\r\nline2')).toBe('"line1\r\nline2"')
    expect(encodeCell('cr\ronly')).toBe('"cr\ronly"')
  })

  it('always quotes a guarded value (OWASP: prefix and quote)', () => {
    expect(encodeCell('=1+1')).toBe(`"'=1+1"`)
    expect(encodeCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
    expect(encodeCell('-5')).toBe(`"'-5"`)
  })
})

describe('toCsv', () => {
  it('starts with a UTF-8 BOM by default', () => {
    expect(toCsv([['a']])).toBe(`${UTF8_BOM}a\r\n`)
    expect(UTF8_BOM).toBe('﻿')
  })

  it('omits the BOM when asked', () => {
    expect(toCsv([['a']], { bom: false })).toBe('a\r\n')
  })

  it('joins cells with commas and ends every record with CRLF', () => {
    expect(
      toCsv(
        [
          ['h1', 'h2'],
          ['x', 'y,z'],
        ],
        { bom: false },
      ),
    ).toBe('h1,h2\r\nx,"y,z"\r\n')
  })

  it('gives an empty string for no rows (BOM only when on)', () => {
    expect(toCsv([], { bom: false })).toBe('')
    expect(toCsv([])).toBe(UTF8_BOM)
  })
})
