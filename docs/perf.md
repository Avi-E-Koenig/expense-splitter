# Performance (#22)

A Lighthouse pass on production, against #22's bar: Performance > 85, Accessibility > 90 and Best practices > 90, mobile, throttled, incognito, median of 3.

## How it was run

```sh
node scripts/lighthouse.mjs https://split.avi-koenig.dev
```

The script runs `npx --yes lighthouse@13.8.0` with these flags:

- `--form-factor=mobile --throttling-method=simulate` (Lighthouse's mobile defaults, stated)
- `--only-categories=performance,accessibility,best-practices`
- `--chrome-flags="--headless=new --incognito"`: Chrome keeps its sandbox. `--no-sandbox` is added only when the script is given `--no-sandbox`.

It runs 3 times per page, on Playwright's Chromium, and reports the median score per category. The metrics and bytes come from the median run by Performance. Lighthouse isn't a dependency of the project: npx fetches it at the pinned version, so the lockfile is unchanged.

The child process gets an allow-listed environment only: `PATH`, `LANG`, `CHROME_PATH`, and `HOME` pointed at the temp folder. None of the calling shell's other variables, credentials included, reach npx or Chrome. The temp folder, raw reports included, is removed at the end, even on failure; `--keep` keeps it.

The checks are anonymous page navigation of `/`, `/guest` and `/privacy`: no form is submitted and no demo is created. Loading `/guest` renders the Turnstile widget, which may fetch a token on its own, and the pages may set cookies; incognito only keeps them from outlasting the run.

## Results

Origin: https://split.avi-koenig.dev · Lighthouse 13.8.0 · Chrome/160.0.0.0 · 2026-12-16T03:45:32.242Z

| page       | Performance | Accessibility | Best practices | runs (P · A · BP)                       |
| ---------- | ----------- | ------------- | -------------- | --------------------------------------- |
| `/`        | 100         | 100           | 100            | 100/100/100 · 100/100/100 · 100/100/100 |
| `/guest`   | 100         | 100           | 100            | 100/100/100 · 100/100/100 · 100/100/100 |
| `/privacy` | 100         | 100           | 100            | 100/100/100 · 100/100/100 · 100/100/100 |

| page       | FCP   | LCP   | TBT   | CLS | SI    | TTI   |
| ---------- | ----- | ----- | ----- | --- | ----- | ----- |
| `/`        | 1.0 s | 1.0 s | 10 ms | 0   | 1.7 s | 1.5 s |
| `/guest`   | 1.0 s | 1.0 s | 20 ms | 0   | 1.0 s | 1.8 s |
| `/privacy` | 1.0 s | 1.0 s | 10 ms | 0   | 1.0 s | 1.5 s |

| page       | JS (own)  | JS (third-party) | CSS     | fonts    | total      | requests |
| ---------- | --------- | ---------------- | ------- | -------- | ---------- | -------- |
| `/`        | 150.7 KiB | 0.0 KiB          | 9.6 KiB | 54.4 KiB | 229.6 KiB  | 18       |
| `/guest`   | 221.0 KiB | 27.8 KiB         | 9.7 KiB | 54.4 KiB | 2092.5 KiB | 32       |
| `/privacy` | 150.7 KiB | 0.0 KiB          | 9.6 KiB | 54.4 KiB | 237.1 KiB  | 20       |

**Every page passes the bar.** Each median is 100. Every single run in this pass scored 100; earlier passes the same day had a lowest single run of 95 (`/guest`, Performance) and then 99 (`/privacy`, Performance).

- **Story 130 (landing interactive in under 2 s):** the landing page's simulated mobile TTI is 1.5 s in this pass, but 2.1 s and 2.0 s in the two earlier passes the same day. That is borderline, so it is recorded as such, not as passed. Lighthouse no longer scores TTI, but it is the spec's own measure.
- **The group page** is measured separately, signed in: see [Group page](#group-page) below.

## Group page

The signed-in dashboard can't be reached anonymously, so Lighthouse doesn't cover it. `e2e/dashboard-perf.spec.ts` measures it instead:

- CI's production build with the local stack, Chromium, 375 × 800, as the shared owner on Trip to Japan.
- Measured over the load, the streamed sections, and one activity row opened.
- **CLS** is Chrome's definition, the largest session window (shifts under 1 s apart, windows of at most 5 s). The total of every shift is printed beside it.
- **LCP** is unthrottled, so it is indicative only, not a mobile field measure.
- The test runs with retries off: a retry measures a warmer page and once hid a regression.

| when                      | CLS                        | total shift | LCP              |
| ------------------------- | -------------------------- | ----------- | ---------------- |
| Before #97, first attempt | **0.7432**                 | 0.7432      | 396–456 ms       |
| Before #97, one retry     | 0.0377                     | 0.0377      | 440 ms           |
| After #97, 3 runs         | **0.0029**, 0.0029, 0.0029 | 0.0029      | 460, 424, 488 ms |

**Before #97:**

- The fallback was one line of text ("Loading the group…") with the mobile footer just under it.
- The streamed dashboard pushed the footer down by up to about 550px.
- How far it moved depended on what painted first. That is why the retry measured less.

**#97 (#95)** made two changes:

- `<main>` keeps at least a viewport's height, so the footer starts below the fold.
- A skeleton shaped like the dashboard replaced the text fallback.

The 0.0029 left is the column moving about 2px when the group list's placeholder becomes its button.

**Outstanding (#22):** a throttled, mobile-like measure of the group page's load time. Spec 130 asks for under 3 s.

## Bundle size

Next 16 removed the per-route `size` and `First Load JS` columns from `next build` (`node_modules/next/dist/docs/app/guides/upgrading/version-16.md`): its route table lists rendering modes only. The third table above, what each page actually transfers (compressed), takes its place.

- Our own JavaScript is about 151 KiB on the landing and privacy pages, and 221 KiB on `/guest`, which also loads the demo form and the Turnstile wrapper.
- Most of `/guest`'s 2.1 MB total (2,093 KiB in this pass) is Cloudflare's own Turnstile challenge: one challenge-platform XHR of about 1.6 MB, plus its 213 KB document. That is third-party and happens on page load before any interaction. It doesn't affect the scores (they stay 100), but it is the page's main cost on a metered connection.
