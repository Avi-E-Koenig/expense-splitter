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

export const UTF8_BOM = '﻿'

/**
 * Characters that make Excel, Sheets or LibreOffice treat a cell as a
 * formula (or, for tab/CR/LF, can hide one): = + - @ tab CR LF, and the
 * full-width ＝ ＋ － ＠ that some spreadsheets normalise to ASCII.
 */
const FORMULA_TRIGGER = /^[=+\-@\t\r\n＝＋－＠]/

const NEEDS_QUOTES = /[",\r\n]/

/** Prefix `'` to a value a spreadsheet would read as a formula. */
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
