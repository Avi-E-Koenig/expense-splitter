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

It runs 3 times per page, on Playwright's Chromium, and reports the median score per category. The metrics and bytes come from the median run by Performance; TTI is also reported as the median of the three runs, with each run. Lighthouse isn't a dependency of the project: npx fetches it at the pinned version, so the lockfile is unchanged.

The child process gets an allow-listed environment only: `PATH`, `LANG`, `CHROME_PATH`, and `HOME` pointed at the temp folder. None of the calling shell's other variables, credentials included, reach npx or Chrome. The temp folder, raw reports included, is removed at the end, even on failure; `--keep` keeps it.

The checks are anonymous page navigation of `/`, `/guest` and `/privacy`. Since #167, loading `/guest` with nobody signed in starts a demo as soon as Turnstile issues a token, so a run against production creates a guest (and its five sample groups) per `/guest` load. Production uses the real Turnstile keys, which may stop a headless run before that. The pages may set cookies; incognito only keeps them from outlasting the run.

## Results

Origin: https://split.avi-koenig.dev · Lighthouse 13.8.0 · Chrome/160.0.0.0 · 2026-12-17T10:45:09.632Z

| page       | Performance | Accessibility | Best practices | runs (P · A · BP)                       |
| ---------- | ----------- | ------------- | -------------- | --------------------------------------- |
| `/`        | 100         | 100           | 100            | 100/100/100 · 100/100/100 · 100/100/100 |
| `/guest`   | 100         | 100           | 100            | 100/100/100 · 100/100/100 · 100/100/100 |
| `/privacy` | 100         | 100           | 100            | 100/100/100 · 100/100/100 · 100/100/100 |

| page       | FCP   | LCP   | TBT  | CLS | SI    | TTI   |
| ---------- | ----- | ----- | ---- | --- | ----- | ----- |
| `/`        | 1.0 s | 1.0 s | 0 ms | 0   | 1.0 s | 1.0 s |
| `/guest`   | 1.0 s | 1.0 s | 0 ms | 0   | 1.0 s | 1.0 s |
| `/privacy` | 1.0 s | 1.0 s | 0 ms | 0   | 1.0 s | 1.5 s |

| page       | TTI, median of runs | runs                     |
| ---------- | ------------------- | ------------------------ |
| `/`        | 0.97 s              | 0.96 s · 1.49 s · 0.97 s |
| `/guest`   | 0.97 s              | 0.97 s · 2.64 s · 0.97 s |
| `/privacy` | 1.49 s              | 1.49 s · 1.49 s · 0.97 s |

| page       | JS (own)  | JS (third-party) | CSS      | fonts    | total      | requests |
| ---------- | --------- | ---------------- | -------- | -------- | ---------- | -------- |
| `/`        | 152.1 KiB | 0.0 KiB          | 10.6 KiB | 54.4 KiB | 231.9 KiB  | 18       |
| `/guest`   | 222.5 KiB | 28.9 KiB         | 10.6 KiB | 54.4 KiB | 1808.4 KiB | 34       |
| `/privacy` | 152.1 KiB | 0.0 KiB          | 10.6 KiB | 54.4 KiB | 240.2 KiB  | 20       |

**Every page passes the bar.** Each median is 100. Two more passes the same morning (2026-12-17, 10:42Z and 10:43Z) also had medians of 100 everywhere; their lowest single run was 94 (`/guest`, Performance, the first run of each pass).

The second table's metrics come from the median run by Performance score; the TTI table takes the median of the three runs' own TTIs, which is the measure Avi set for story 130 (#22, 2026-12-17).

- **Story 130 (landing interactive in under 2 s): passes.** The bar is a median of 3 simulated mobile TTIs ≤ 2.0 s. The landing page's median is 0.97 s, with runs from 0.96 s to 1.49 s. The two other passes that morning gave medians of 1.10 s (0.96–1.49 s) and 0.97 s (0.96–1.49 s). On 2026-12-16 the same measure ran from 1.5 s to 2.1 s across passes, which was borderline then. Lighthouse no longer scores TTI, but it is the spec's own measure.
- **`/guest` and `/privacy`** have no TTI bar of their own; `/guest`'s slow run (2.64 s) is the page's first, cold load of Turnstile.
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
| After #22, CI, 3 runs     | **0**, 0, 0                | 0           | 416, 396, 544 ms |

**Before #97:**

- The fallback was one line of text ("Loading the group…") with the mobile footer just under it.
- The streamed dashboard pushed the footer down by up to about 550px.
- How far it moved depended on what painted first. That is why the retry measured less.

**#97 (#95)** made two changes:

- `<main>` keeps at least a viewport's height, so the footer starts below the fold.
- A skeleton shaped like the dashboard replaced the text fallback.

The 0.0029 left after #97 was the column moving about 2px when the group list's placeholder (40px) became its toggle (37px). #22 made the toggle a 44px touch target and the placeholder the same height, so nothing moves.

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

| run (#22, CI) | LCP     | dashboard | FCP     | TTFB   | CLS    |
| ------------- | ------- | --------- | ------- | ------ | ------ |
| 1             | 1748 ms | 1825 ms   | 1748 ms | 565 ms | 0.1784 |
| 2             | 1996 ms | 1972 ms   | 1584 ms | 564 ms | 0.0614 |
| 3             | 2168 ms | 2149 ms   | 1636 ms | 564 ms | 0.0626 |

**Under 3 s in every run, with at least 0.8 s to spare.** This is a CI runner with simulated throttling, not a phone, so it's indicative. TTFB is one throttled round trip on a local server: a hosted deployment adds its own server time.

| run (#168, CI) | LCP     | dashboard | FCP     | TTFB   | CLS    |
| -------------- | ------- | --------- | ------- | ------ | ------ |
| 1              | 1684 ms | 1744 ms   | 1684 ms | 565 ms | 0.0005 |

**The throttled CLS is asserted below 0.1** (#168). Throttled, the web font arrives about when the dashboard paints, so the fallback has to take the same space. Next's `local(Arial)` fallback for Manrope only applies where Arial is installed: on CI's Linux (and likely Android) the wider system font wrapped a guest's header at 375px, which gave CLS 0.06–0.18 in the #22 runs above. `app/globals.css` now declares its own metric-matched fallback faces (regular and bold, `size-adjust` and ascent/descent overrides from next/font's formula) over Arial, Liberation Sans, Arimo, Helvetica and Roboto, and `app/fonts.ts` turns off next/font's own.

### Entry to confirmation

FM's targets include expense entry to confirmation in under 1 s, with optimistic updates, and balance recalculation in under 500 ms. `e2e/dashboard-perf.spec.ts › "adding an expense: shown under 1 s after Save, on a 4× slower CPU"` adds a $40.00 expense as its own guest, at 375 × 800 with the CPU slowed 4× (the network isn't throttled: the pending row doesn't wait for it). From the Save click it records:

- **shown:** the new description in the pending list or the activity list (the "Saving…" row);
- **balance:** the balance card showing the new balance;
- **saved:** the server's "Saved …" notice.

It asserts shown < 1 s, FM's target. The balance waits for the server's refresh, which a busy runner slows, so its guard is a looser 1 s; the values are recorded against 500 ms here.

| run (#22, CI) | shown | balance | saved  |
| ------------- | ----- | ------- | ------ |
| 1             | 37 ms | 347 ms  | 222 ms |
| 2             | 41 ms | 252 ms  | 139 ms |
| 3             | 59 ms | 408 ms  | 213 ms |

The balance follows the server's answer (the page refreshes from the database), not the optimistic row, so it comes after "saved". On CI's local stack it was inside 500 ms in all three runs, by 92 ms at the closest. A hosted deployment adds its own round trip.

## Bundle size

Next 16 removed the per-route `size` and `First Load JS` columns from `next build` (`node_modules/next/dist/docs/app/guides/upgrading/version-16.md`): its route table lists rendering modes only. The third table above, what each page actually transfers (compressed), takes its place.

- Our own JavaScript is about 151 KiB on the landing and privacy pages, and 221 KiB on `/guest`, which also loads the demo form and the Turnstile wrapper.
- Most of `/guest`'s 2.1 MB total (2,093 KiB in this pass) is Cloudflare's own Turnstile challenge: one challenge-platform XHR of about 1.6 MB, plus its 213 KB document. That is third-party and happens on page load before any interaction. It doesn't affect the scores (they stay 100), but it is the page's main cost on a metered connection.
