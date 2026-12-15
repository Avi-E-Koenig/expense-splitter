/**
 * A small RFC 4180 CSV writer with a spreadsheet formula-injection guard.
 * Pure: no I/O, no Node or browser APIs, so a route handler or the browser
 * can both use it.
 *
 * - Records end with CRLF, the last one too (RFC 4180 §2.1-2.2).
 * - A cell is quoted when it holds a comma, a double quote, CR or LF, and
 *   its quotes are doubled (§2.6-2.7). Other cells stay bare.
 * - Every cell goes through `guardFormula` first (OWASP "CSV Injection"):
 *   a value that a spreadsheet could read as a formula gets a leading `'`
 *   and is always quoted.
 * - The output starts with a UTF-8 BOM by default: without it Excel reads
 *   a UTF-8 file in the system's legacy code page and garbles non-Latin
 *   text. Sheets and LibreOffice accept the BOM.
 */

export const UTF8_BOM = '\uFEFF'

/**
 * Characters that make Excel, Sheets or LibreOffice treat a cell as a
 * formula: = + - @ and the full-width ＝ ＋ － ＠ that some spreadsheets
 * normalise to ASCII. A leading tab, CR or LF also counts (it can hide one).
 */
const TRIGGER = '=+\\-@\\uFF1D\\uFF0B\\uFF0D\\uFF20'

/**
 * Invisible characters an importer may trim before it sees the trigger:
 * any Unicode whitespace (`\s` includes NBSP, U+3000 and the BOM),
 * zero-width characters (ZWSP/ZWNJ/ZWJ, word joiner, invisible operators)
 * and bidi marks and embeddings, which right-to-left names make likely.
 */
const INVISIBLE = '\\s\\u180E\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064'

const FORMULA_TRIGGER = new RegExp(
  `^(?:[\\t\\r\\n]|[${INVISIBLE}]*[${TRIGGER}])`,
)

const NEEDS_QUOTES = /[",\r\n]/

/**
 * Prefix `'` to a value a spreadsheet would read as a formula, also when
 * the trigger sits behind leading whitespace or invisible characters. The
 * original value is kept whole after the `'`.
 */
export function guardFormula(value: string): string {
  return FORMULA_TRIGGER.test(value) ? `'${value}` : value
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
