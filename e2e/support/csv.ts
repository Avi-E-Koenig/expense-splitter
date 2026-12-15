/**
 * A strict RFC 4180 reader for checking exported files: CRLF record ends
 * (the last one too), quoted fields with doubled quotes, nothing else.
 * Anything off-spec throws, so a test can't pass on a lenient parse.
 */
export function parseCsvStrict(text: string): string[][] {
  if (!text.endsWith('\r\n')) throw new Error('the last record must end CRLF')
  const rows: string[][] = []
  let row: string[] = []
  let i = 0
  while (i < text.length) {
    let cell = ''
    if (text[i] === '"') {
      i++
      for (;;) {
        if (i >= text.length) throw new Error('unterminated quoted field')
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            cell += '"'
            i += 2
            continue
          }
          i++
          break
        }
        cell += text[i++]
      }
    } else {
      while (i < text.length && !/[",\r\n]/.test(text[i]!)) cell += text[i++]
      if (text[i] === '"') throw new Error(`stray quote at ${i}`)
    }
    row.push(cell)
    if (text[i] === ',') {
      i++
    } else if (text.startsWith('\r\n', i)) {
      rows.push(row)
      row = []
      i += 2
    } else {
      throw new Error(`bare CR or LF, or junk after a field, at ${i}`)
    }
  }
  const width = rows[0]?.length
  rows.forEach((r, n) => {
    if (r.length !== width) throw new Error(`row ${n} has ${r.length} cells`)
  })
  return rows
}
