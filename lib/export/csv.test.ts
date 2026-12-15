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
    // A trigger after leading whitespace, a BOM or a zero-width character:
    // importers that trim would otherwise expose it.
    [' =1', "' =1"],
    ['   =HYPERLINK("x")', `'   =HYPERLINK("x")`],
    ['\u00A0+1', "'\u00A0+1"],
    ['\u3000＝1', "'\u3000＝1"],
    ['\uFEFF=1', "'\uFEFF=1"],
    ['\u200B@x', "'\u200B@x"],
    ['\u2060-1', "'\u2060-1"],
    ['\u200F=1', "'\u200F=1"],
    ['\u202B+1', "'\u202B+1"],
    ['\u0085=1', "'\u0085=1"],
    ['\u061C+1', "'\u061C+1"],
    ['\u2066=1', "'\u2066=1"],
    ['\u2067-1', "'\u2067-1"],
    ['\u2068@x', "'\u2068@x"],
    ['\u2069＝1', "'\u2069＝1"],
    [' \t\u200B =1', "' \t\u200B =1"],
  ])('neutralises a leading trigger: %j', (input, expected) => {
    expect(guardFormula(input)).toBe(expected)
  })

  it.each(['plain', '12.50', 'a=b', 'x-1', '', ' plain', '\u00A012', '\u200B'])(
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
    expect(encodeCell(' =1')).toBe(`"' =1"`)
  })
})

describe('toCsv', () => {
  it('starts with a UTF-8 BOM by default', () => {
    expect(toCsv([['a']])).toBe(`${UTF8_BOM}a\r\n`)
    expect(UTF8_BOM).toBe('\uFEFF')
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
