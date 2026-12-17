#!/usr/bin/env node
/**
 * Lighthouse pass for #22: mobile, simulated throttling, a fresh headless
 * Chrome profile per run, 3 runs per page, the median reported. Anonymous
 * page navigation only: no form is submitted and no demo is created.
 *
 *   node scripts/lighthouse.mjs [origin] [--keep] [--no-sandbox]
 *
 * Runs Lighthouse through npx at a pinned version (no dependency added);
 * Chrome is Playwright's Chromium unless CHROME_PATH is set. Prints the
 * markdown tables for docs/perf.md.
 *
 * - The child gets an allow-listed environment only (PATH, LANG, CHROME_PATH,
 *   HOME pointed at the temp folder), never this shell's secrets.
 * - Chrome keeps its sandbox unless --no-sandbox is passed.
 * - The temp folder, raw reports included, is removed at the end, even on
 *   failure, unless --keep is passed.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

export const LIGHTHOUSE = 'lighthouse@13.8.0'
const args = process.argv.slice(2)
const KEEP = args.includes('--keep')
const NO_SANDBOX = args.includes('--no-sandbox')
const ORIGIN =
  args.find((a) => !a.startsWith('--')) ?? 'https://split.avi-koenig.dev'
const PATHS = ['/', '/guest', '/privacy']
const RUNS = 3
const CATEGORIES = ['performance', 'accessibility', 'best-practices']
const METRICS = [
  ['first-contentful-paint', 'FCP'],
  ['largest-contentful-paint', 'LCP'],
  ['total-blocking-time', 'TBT'],
  ['cumulative-layout-shift', 'CLS'],
  ['speed-index', 'SI'],
  ['interactive', 'TTI'],
]

function playwrightChromium() {
  const root = join(homedir(), '.cache', 'ms-playwright')
  const dir = readdirSync(root)
    .filter((d) => /^chromium-\d+$/.test(d))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))[0]
  if (!dir)
    throw new Error('No Playwright Chromium: npx playwright install chromium')
  return join(root, dir, 'chrome-linux64', 'chrome')
}

const chrome = process.env.CHROME_PATH ?? playwrightChromium()
const out = mkdtempSync(join(tmpdir(), 'lighthouse-'))

// Only what npx and Chrome need: nothing else from this shell.
const childEnv = {
  PATH: process.env.PATH,
  HOME: out,
  LANG: process.env.LANG ?? 'C.UTF-8',
  CHROME_PATH: chrome,
}

function run(url, i) {
  const file = join(out, `${encodeURIComponent(url)}-${i}.json`)
  execFileSync(
    'npx',
    [
      '--yes',
      LIGHTHOUSE,
      url,
      '--output=json',
      `--output-path=${file}`,
      `--only-categories=${CATEGORIES.join(',')}`,
      // The defaults, stated: mobile emulation, simulated throttling.
      '--form-factor=mobile',
      '--throttling-method=simulate',
      `--chrome-flags=--headless=new --incognito${NO_SANDBOX ? ' --no-sandbox' : ''}`,
      '--quiet',
    ],
    // chrome-launcher on WSL makes its profile folders relative to the
    // working directory: keep them in the temp folder.
    { cwd: out, env: childEnv, stdio: 'inherit' },
  )
  return JSON.parse(readFileSync(file, 'utf8'))
}

/**
 * What the page downloads, by type (KiB transferred, compressed). Next 16's
 * build no longer prints route sizes, so this is the bundle measure.
 */
function transfer(report) {
  const items = report.audits['network-requests'].details.items
  const kib = (filter) =>
    (
      items.filter(filter).reduce((sum, r) => sum + (r.transferSize ?? 0), 0) /
      1024
    ).toFixed(1)
  const own = (r) => new URL(r.url).origin === new URL(ORIGIN).origin
  return {
    js: kib((r) => r.resourceType === 'Script' && own(r)),
    jsThirdParty: kib((r) => r.resourceType === 'Script' && !own(r)),
    css: kib((r) => r.resourceType === 'Stylesheet'),
    fonts: kib((r) => r.resourceType === 'Font'),
    total: kib(() => true),
    requests: items.length,
  }
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const score = (r, c) => Math.round(r.categories[c].score * 100)

try {
  const rows = []
  for (const path of PATHS) {
    const url = new URL(path, ORIGIN).href
    const reports = Array.from({ length: RUNS }, (_, i) => run(url, i))
    // The median run by performance score supplies the metrics.
    const perf = reports.map((r) => score(r, 'performance'))
    const mid = reports[perf.indexOf(median(perf))]
    rows.push({
      path,
      scores: CATEGORIES.map((c) => median(reports.map((r) => score(r, c)))),
      all: CATEGORIES.map((c) => reports.map((r) => score(r, c)).join('/')),
      metrics: METRICS.map(([id]) => mid.audits[id].displayValue),
      // Story 130's measure (#22): the median of the runs' own TTIs, not
      // the TTI of the median-by-score run, with every run for the spread.
      tti: reports.map((r) => r.audits.interactive.numericValue),
      bytes: transfer(mid),
      version: mid.lighthouseVersion,
      chrome: mid.environment.hostUserAgent.match(/Chrome\/[\d.]+/)?.[0],
      fetched: mid.fetchTime,
    })
  }

  console.log(
    `Origin: ${ORIGIN} · Lighthouse ${rows[0].version} · ${rows[0].chrome} · ${rows[0].fetched}\n`,
  )
  console.log(
    '| page | Performance | Accessibility | Best practices | runs (P · A · BP) |',
  )
  console.log('|---|---|---|---|---|')
  for (const r of rows) {
    console.log(
      `| \`${r.path}\` | ${r.scores.join(' | ')} | ${r.all.join(' · ')} |`,
    )
  }
  console.log(`\n| page | ${METRICS.map(([, n]) => n).join(' | ')} |`)
  console.log(`|---|${METRICS.map(() => '---').join('|')}|`)
  for (const r of rows)
    console.log(`| \`${r.path}\` | ${r.metrics.join(' | ')} |`)
  const sec = (ms) => `${(ms / 1000).toFixed(2)} s`
  console.log('\n| page | TTI, median of runs | runs |')
  console.log('|---|---|---|')
  for (const { path, tti } of rows)
    console.log(
      `| \`${path}\` | ${sec(median(tti))} | ${tti.map(sec).join(' · ')} |`,
    )
  console.log(
    '\n| page | JS (own) | JS (third-party) | CSS | fonts | total | requests |',
  )
  console.log('|---|---|---|---|---|---|---|')
  for (const { path, bytes: b } of rows) {
    console.log(
      `| \`${path}\` | ${b.js} KiB | ${b.jsThirdParty} KiB | ${b.css} KiB | ${b.fonts} KiB | ${b.total} KiB | ${b.requests} |`,
    )
  }
  if (KEEP) console.log(`\nRaw reports: ${out}`)
} finally {
  if (!KEEP) rmSync(out, { recursive: true, force: true })
}
