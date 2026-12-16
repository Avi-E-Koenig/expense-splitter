# Performance (#22)

A Lighthouse pass on production, against #22's bar: Performance > 85, Accessibility > 90 and Best practices > 90, mobile, throttled, incognito, median of 3.

## How it was run

```sh
node scripts/lighthouse.mjs https://split.avi-koenig.dev
```

The script runs `npx --yes lighthouse@13.8.0` with these flags:

- `--form-factor=mobile --throttling-method=simulate` (Lighthouse's mobile defaults, stated)
- `--only-categories=performance,accessibility,best-practices`
- `--chrome-flags="--headless=new --incognito --no-sandbox"`

It runs 3 times per page, on Playwright's Chromium, and reports the median score per category. The metrics and bytes come from the median run by Performance. Lighthouse isn't a dependency of the project: npx fetches it at the pinned version, so the lockfile is unchanged.

The checks are read-only GETs of `/`, `/guest` and `/privacy`. `/guest` is only loaded: its demo is never started and Turnstile is never solved.

## Results

Origin: https://split.avi-koenig.dev · Lighthouse 13.8.0 · Chrome/160.0.0.0 · 2026-12-16T03:24:42.423Z

| page       | Performance | Accessibility | Best practices | runs (P · A · BP)                       |
| ---------- | ----------- | ------------- | -------------- | --------------------------------------- |
| `/`        | 100         | 100           | 100            | 100/100/100 · 100/100/100 · 100/100/100 |
| `/guest`   | 100         | 100           | 100            | 100/100/100 · 100/100/100 · 100/100/100 |
| `/privacy` | 100         | 100           | 100            | 99/100/100 · 100/100/100 · 100/100/100  |

| page       | FCP   | LCP   | TBT   | CLS | SI    | TTI   |
| ---------- | ----- | ----- | ----- | --- | ----- | ----- |
| `/`        | 1.0 s | 1.0 s | 80 ms | 0   | 1.0 s | 2.0 s |
| `/guest`   | 1.0 s | 1.0 s | 40 ms | 0   | 1.0 s | 2.6 s |
| `/privacy` | 1.0 s | 1.0 s | 40 ms | 0   | 1.0 s | 1.9 s |

| page       | JS (own)  | JS (third-party) | CSS     | fonts    | total      | requests |
| ---------- | --------- | ---------------- | ------- | -------- | ---------- | -------- |
| `/`        | 150.7 KiB | 0.0 KiB          | 9.6 KiB | 54.4 KiB | 229.5 KiB  | 18       |
| `/guest`   | 221.1 KiB | 27.8 KiB         | 9.6 KiB | 54.4 KiB | 2125.0 KiB | 32       |
| `/privacy` | 150.7 KiB | 0.0 KiB          | 9.7 KiB | 54.4 KiB | 237.1 KiB  | 20       |

**Every page passes the bar** (each score 100; the lowest single run was 99).

- **Story 130 (landing interactive in under 2 s):** the landing page's simulated mobile TTI is 2.0 s, right on the line. An earlier run the same day measured 2.1 s. Lighthouse no longer scores TTI, but it is the spec's own measure, so it is reported as borderline, not passed.
- **The group page (< 3 s, no layout shift) isn't measured here.** It needs a signed-in session, and these runs are anonymous. Layout shift on it is covered by `e2e/charts-dashboard.spec.ts`. A timed, signed-in run is still owed to #22.

## Bundle size

Next 16 removed the per-route `size` and `First Load JS` columns from `next build` (`node_modules/next/dist/docs/app/guides/upgrading/version-16.md`): its route table lists rendering modes only. The third table above, what each page actually transfers (compressed), takes its place.

- Our own JavaScript is about 151 KiB on the landing and privacy pages, and 221 KiB on `/guest`, which also loads the demo form and the Turnstile wrapper.
- Most of `/guest`'s 2.1 MB total is Cloudflare's own Turnstile challenge: one challenge-platform XHR of about 1.6 MB, plus its 213 KB document. That is third-party and happens on page load before any interaction. It doesn't affect the scores (they stay 100), but it is the page's main cost on a metered connection.
