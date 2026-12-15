import { ArrowDownLeft, ArrowRight } from 'lucide-react'

// A static picture of the dashboard, built from the same tokens as the app
// instead of a screenshot: it costs no image bytes, can't shift the layout
// while loading, and follows the theme. The figures are illustrative (Trip
// to Japan from the sample data) but zero-sum: 186.40 + 142.75 + 83.15 =
// 412.30. The card itself is hidden from assistive tech; the caption labels
// it as illustrative for everyone and describes it to screen readers.
//
// Hidden when the viewport is under 20em: em media queries scale with the
// browser's text size, so that's only below 320px at default text, but
// below 640px at 200%, where the card's mono figures can't fit anyway. The
// overflow-hidden is a backstop so it can never widen the page.

type Debtor = { name: string; initials: string; color: string; amount: string }

// avatarColor values from data/sample-groups.json.
const DEBTORS: Debtor[] = [
  {
    name: 'Jordan Park',
    initials: 'JP',
    color: '#F59E0B',
    amount: '186.40',
  },
  { name: 'Sam Rivera', initials: 'SR', color: '#EC4899', amount: '142.75' },
  { name: 'Taylor Kim', initials: 'TK', color: '#14B8A6', amount: '83.15' },
]

export function ProductShot() {
  return (
    <figure className="max-[20em]:hidden">
      <figcaption className="mb-2 font-mono text-xs text-text-tertiary">
        Illustrative preview
        <span className="sr-only">
          : a group dashboard where, in Trip to Japan, three friends owe you
          $412.30 in total.
        </span>
      </figcaption>
      <div
        data-product-shot
        aria-hidden="true"
        className="overflow-hidden rounded-xl border border-border bg-surface shadow-lg"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-b border-border-subtle px-5 py-4">
          <span className="font-bold">Trip to Japan</span>
          <span className="font-mono text-xs text-text-tertiary">
            4 members · USD
          </span>
        </div>

        <div className="m-5 rounded-lg bg-owed-subtle p-4">
          <span className="text-sm text-text-secondary">You are owed</span>
          <span className="mt-1 flex items-center gap-2 font-mono text-xl font-medium text-owed tabular-nums">
            <ArrowDownLeft className="size-5" strokeWidth={1.75} />
            +$412.30
          </span>
        </div>

        <ul className="mx-5 divide-y divide-border-subtle">
          {DEBTORS.map((d) => (
            <li key={d.name} className="flex items-center gap-3 py-3">
              <span
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-bold text-[#0A0D13]"
                style={{ backgroundColor: d.color }}
              >
                {d.initials}
              </span>
              <span className="min-w-0 flex-1 text-sm">
                {d.name} <span className="text-text-secondary">owes you</span>
              </span>
              <span className="shrink-0 font-mono text-sm font-medium text-owed tabular-nums">
                ${d.amount}
              </span>
            </li>
          ))}
        </ul>

        <div className="m-5 mt-2 flex items-center justify-between gap-3 rounded-lg border border-border-subtle px-4 py-3">
          <span className="min-w-0">
            <span className="block text-sm font-medium">
              Kyoto ryokan (2 nights)
            </span>
            <span className="block font-mono text-xs text-text-tertiary tabular-nums">
              ¥120,000 · 149.00 JPY/USD
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1 font-mono text-sm font-medium tabular-nums">
            <ArrowRight
              className="size-4 text-text-tertiary"
              strokeWidth={1.75}
            />
            $805.37
          </span>
        </div>
      </div>
    </figure>
  )
}
