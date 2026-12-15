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
    // The TAB also starts a segment a TAB-delimited import reads as its own
    // cell, so that segment is guarded too (#80).
    [' \t\u200B =1', "' \t'\u200B =1"],
  ])('neutralises a leading trigger: %j', (input, expected) => {
    expect(guardFormula(input)).toBe(expected)
  })

  it.each([
    // Semicolon-locale Excel splits a comma CSV on ";": each segment is a
    // cell there, so a trigger that starts one is guarded (#80).
    ['Lunch;=1+1;', "Lunch;'=1+1;"],
    ['a;+1', "a;'+1"],
    ['a; -1', "a;' -1"],
    ['a;\u00A0\u200B@x', "a;'\u00A0\u200B@x"],
    ['a;b;=c', "a;b;'=c"],
    // The same after a TAB (a TAB-delimited import).
    ['Lunch\t=1+1', "Lunch\t'=1+1"],
    ['a\t @x', "a\t' @x"],
    // After a line break (CRLF, CR or LF), the breaks kept as they were.
    ['Lunch\r\n=1+1;', "Lunch\r\n'=1+1;"],
    ['Lunch\r=1+1', "Lunch\r'=1+1"],
    ['Lunch\n=1+1', "Lunch\n'=1+1"],
    ['a\r\n  +1\nb\r\n@c', "a\r\n'  +1\nb\r\n'@c"],
    ['a\r\n\r\n=1', "a\r\n\r\n'=1"],
    ['a\n\u200B=1', "a\n'\u200B=1"],
    // Both at once, and a leading trigger too.
    ['=a;=b\t=c', "'=a;'=b\t'=c"],
  ])('neutralises a trigger after ; or TAB: %j', (input, expected) => {
    expect(guardFormula(input)).toBe(expected)
  })

  it.each([
    'a;b',
    'a; b',
    'x\ty',
    'a=b;c-d',
    'Lunch;12.50',
    'line1\r\nline2',
    'a\r\n\r\nb',
    'a\rb\nc',
  ])('leaves a segment without a trigger alone: %j', (input) => {
    expect(guardFormula(input)).toBe(input)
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

  it('quotes a value with ; or TAB, so a semicolon- or TAB-delimited import keeps it one cell', () => {
    expect(encodeCell('a;b')).toBe('"a;b"')
    expect(encodeCell('x\ty')).toBe('"x\ty"')
    expect(encodeCell('Lunch;=1+1;')).toBe(`"Lunch;'=1+1;"`)
    expect(encodeCell('Lunch\r\n=1+1;')).toBe(`"Lunch\r\n'=1+1;"`)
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
