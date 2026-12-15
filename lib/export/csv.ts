/**
 * A small RFC 4180 CSV writer with a spreadsheet formula-injection guard.
 * Pure: no I/O, no Node or browser APIs, so a route handler or the browser
 * can both use it.
 *
 * - Records end with CRLF, the last one too (RFC 4180 §2.1-2.2).
 * - A cell is quoted when it holds a comma, a double quote, CR or LF (and
 *   a ";" or TAB, for importers that split on those), and its quotes are
 *   doubled (§2.6-2.7). Other cells stay bare.
 * - Every cell goes through `guardFormula` first (OWASP "CSV Injection"):
 *   a value that a spreadsheet could read as a formula gets a leading `'`
 *   and is always quoted.
 * - The output starts with a UTF-8 BOM by default: without it Excel reads
 *   a UTF-8 file in the system's legacy code page and garbles non-Latin
 *   text. Sheets and LibreOffice accept the BOM.
 */

export const UTF8_BOM = '\uFEFF'

/**
 * A value a spreadsheet could read as a formula: = + - @ (or the full-width
 * ＝ ＋ － ＠ some spreadsheets normalise to ASCII), or a tab, CR or LF that
 * can hide one. The trigger counts even behind leading invisible characters
 * an importer may trim: any Unicode whitespace (\p{White_Space}: NBSP,
 * U+0085, U+3000, ...) and any format character (\p{Cf}: BOM, zero-width
 * characters, bidi marks, embeddings and isolates, U+061C, ...). Property
 * escapes, not a hand list, so no code point in those classes is missed.
 */
const FORMULA_TRIGGER =
  /^[\p{White_Space}\p{Cf}]*[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/u

/**
 * ";" and TAB too: a semicolon-locale Excel reads a comma CSV split on ";",
 * and a TAB-delimited import splits on TAB. Quoted, the field stays one
 * cell there as well.
 */
const NEEDS_QUOTES = /[",;\t\r\n]/

/**
 * Where another importer may start a new cell: ";" and TAB (see
 * NEEDS_QUOTES), and a line break (CRLF, CR or LF), which a lenient or
 * semicolon importer can read as a new record. Captured, so the breaks
 * are written back exactly as they were.
 */
const SEGMENT = /(;|\t|\r\n|\r|\n)/

/**
 * Prefix `'` to a value a spreadsheet would read as a formula, also when
 * the trigger sits behind leading whitespace or invisible characters. The
 * same for each segment after a ";", a TAB or a line break, which a
 * semicolon- or TAB-delimited import (or one that splits records on any
 * break) would read as a cell of its own: "Lunch;=1+1" becomes
 * "Lunch;'=1+1", "Lunch\r\n=1+1" becomes "Lunch\r\n'=1+1". Nothing else
 * changes; line breaks stay as they were.
 */
export function guardFormula(value: string): string {
  const parts = value.split(SEGMENT)
  for (let i = 2; i < parts.length; i += 2) {
    if (FORMULA_TRIGGER.test(parts[i]!)) parts[i] = `'${parts[i]}`
  }
  const guarded = parts.join('')
  return FORMULA_TRIGGER.test(value) ? `'${guarded}` : guarded
}

/** One cell, guarded and quoted as needed. */
export function encodeCell(value: string): string {
  const guarded = guardFormula(value)
  if (guarded === value && !NEEDS_QUOTES.test(value)) return value
  return `"${guarded.replaceAll('"', '""')}"`
}

export interface CsvOptions {
  /** Start with a UTF-8 BOM (default true, for Excel). */
  readonly bom?: boolean
}

/** Rows of string cells to CSV text. Every cell is guarded. */
export function toCsv(
  rows: readonly (readonly string[])[],
  options: CsvOptions = {},
): string {
  const body = rows.map((row) => `${row.map(encodeCell).join(',')}\r\n`)
  return `${options.bom === false ? '' : UTF8_BOM}${body.join('')}`
}
