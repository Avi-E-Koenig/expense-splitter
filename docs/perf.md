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

- **Story 130 (landing interactive in under 2 s):** the landing page's simulated mobile TTI is 1.5 s in this pass, but 2.1 s and 2.0 s in the two earlier passes the same day. A re-check on 2026-12-16 (three runs against production) gave 1.5 s, 1.9 s and 2.0 s. That is borderline, so it is recorded as such, not as passed. Lighthouse no longer scores TTI, but it is the spec's own measure.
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

### Activity in pages (#166)

The page ships the first 25 rows of the activity list; "Load more" asks a Server Action for the next 25 after the last row's sort key (`lib/dashboard/activity-page.ts`). The balances, settle-up, charts, breakdown and CSV still come from the whole ledger, computed on the server: the browser gets their results, not the rows. `e2e/dashboard-paging.spec.ts` checks, on a group of 64 expenses and 2 settlements, that the first document holds rows 1–25 and none of the others, and that no request for more rows goes out until asked.

The server still reads the whole ledger in one `get_group_snapshot` call per page load or "Load more": the summaries need every row, and one statement keeps them consistent with the balances. A keyset read in SQL would need those summaries in SQL too.

The list only ever shows rows read at the page's own revision, so it never runs ahead of the balances and settle-up it sits beside. When "Load more" finds the ledger has moved on, the page is refreshed first and the rows are then read again at its new revision. While a re-read is pending, the balances stay the ones the shown rows came from. A re-read that comes back with less than a page while rows remain (someone deleted or moved the rows shown) starts again from the first page. `app/groups/_components/activity-pages.matrix.test.tsx` checks every pairing of a concurrent write (none, a write that moves the balances, deleted shown rows, deleted remaining rows, moved rows) with what the user does (refresh, Load more, edit, delete).

### Throttled mobile profile

Spec 130 asks for the group page in under 3 s. `e2e/dashboard-perf.spec.ts › "the group page on a throttled mobile profile: LCP and the dashboard under 3 s"` loads the same page with Lighthouse's mobile throttling, applied through DevTools at the request level:

- Slow 4G's 150 ms RTT and 1.6 Mbps become 562.5 ms of latency, 1474.56 kbps down and 675 kbps up.
- The CPU is slowed 4×.
- The viewport is 375 × 800, and the test runs with retries off.

**Dashboard** is the first frame in which the Member balances heading is rendered and visible (a non-zero box and `checkVisibility()`), recorded after that frame has painted. Inserting it isn't enough: streaming inserts it inside a hidden Suspense boundary first. It's timed alongside LCP because LCP is only whichever element paints largest. In every run that was the group's description line in the header ("Two weeks in Tokyo, Kyoto, and…"), real content that stayed in the page.

| run (#108, 5179f94) | LCP     | dashboard | FCP     | TTFB   | CLS    |
| ------------------- | ------- | --------- | ------- | ------ | ------ |
| 1                   | 1716 ms | 1778 ms   | 1716 ms | 563 ms | 0.0342 |
| 2                   | 2036 ms | 2022 ms   | 1604 ms | 564 ms | 0.0032 |
| 3                   | 1672 ms | 1729 ms   | 1672 ms | 564 ms | 0.0342 |

**Under 3 s in every run, with about 1 s to spare.** This is a CI runner with simulated throttling, not a phone, so it's indicative. TTFB is one throttled round trip on a local server: a hosted deployment adds its own server time. The throttled CLS (0.0342) is under 0.1; the unthrottled test above remains the layout-shift guard.

## Bundle size

Next 16 removed the per-route `size` and `First Load JS` columns from `next build` (`node_modules/next/dist/docs/app/guides/upgrading/version-16.md`): its route table lists rendering modes only. The third table above, what each page actually transfers (compressed), takes its place.

- Our own JavaScript is about 151 KiB on the landing and privacy pages, and 221 KiB on `/guest`, which also loads the demo form and the Turnstile wrapper.
- Most of `/guest`'s 2.1 MB total (2,093 KiB in this pass) is Cloudflare's own Turnstile challenge: one challenge-platform XHR of about 1.6 MB, plus its 213 KB document. That is third-party and happens on page load before any interaction. It doesn't affect the scores (they stay 100), but it is the page's main cost on a metered connection.
