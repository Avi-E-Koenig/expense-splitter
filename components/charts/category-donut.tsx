'use client'

import { useNumberLocale } from '@/lib/money/number-locale'
import { centerMoney, expenseCount, money, percent } from '@/lib/charts/format'
import { arcPath, sliceAngles } from '@/lib/charts/scale'
import type { CategoryBreakdown } from '@/lib/charts/shape'
import type { CurrencyCode } from '@/lib/money/currencies'
import { ChartFrame, DataTable, Tooltip } from './chart-frame'
import { categoryColor } from './palette'
import { useDataPoints } from './use-data-points'

const SIZE = 220
const C = SIZE / 2
const OUTER = 100
const INNER = 64

/**
 * Spending by category as a donut, with a legend that names every slice and
 * its amount: the slices' colours are never the only way to tell them apart.
 */
export function CategoryDonut({
  breakdown,
  currency,
  emptyMessage,
  colorOrder,
}: {
  breakdown: CategoryBreakdown
  currency: CurrencyCode
  /** Shown when there is nothing to chart. */
  emptyMessage?: string
  /** Category names in colour-slot order; pass the unfiltered order so a
   * filter never repaints a category. Defaults to this breakdown's order. */
  colorOrder?: readonly string[]
}) {
  const locale = useNumberLocale()
  const { slices, total } = breakdown
  const order = colorOrder ?? slices.map((s) => s.name)
  const { props, tooltipProps, shown, focused } = useDataPoints(slices.length)

  const label = (i: number) => {
    const s = slices[i]
    return [
      s.name,
      `${money(s.total, currency, locale)} · ${percent(s.fraction)} · ${expenseCount(s.count)}`,
    ]
  }

  const arcs = sliceAngles(slices.map((s) => s.total))
  // A slice too small to draw: zero, or a positive amount whose sweep
  // rounds away in floats (1 cent next to 10¹⁶). Its legend row takes focus.
  const drawn = arcs.map(({ start, end }) => end > start)

  const top = slices[0]
  const summary = top
    ? `${money(total, currency, locale)} in ${breakdown.categories} ${breakdown.categories === 1 ? 'category' : 'categories'}. Largest: ${top.name}, ${percent(top.fraction)}.`
    : 'No spending in this range.'

  return (
    <ChartFrame
      title="Spending by category"
      summary={summary}
      empty={slices.length === 0}
      emptyMessage={emptyMessage}
      exportLegend={slices.map((s) => ({
        label: `${s.name}: ${money(s.total, currency, locale)} (${percent(s.fraction)})`,
        fill: categoryColor(s.name, order, s.isOther),
      }))}
      table={
        <DataTable
          caption="Spending by category"
          columns={['Category', 'Spent', 'Share', 'Expenses']}
          rows={slices.map((s) => [
            s.name,
            money(s.total, currency, locale),
            percent(s.fraction),
            String(s.count),
          ])}
        />
      }
    >
      <div className="flex flex-wrap items-center gap-6">
        <div className="relative size-[220px] shrink-0">
          <svg
            role="group"
            aria-label="Categories"
            width={SIZE}
            height={SIZE}
            viewBox={`0 0 ${SIZE} ${SIZE}`}
            className="block overflow-visible"
          >
            {slices.map((s, i) => {
              if (!drawn[i]) return null
              const { start, end } = arcs[i]
              return (
                <g
                  key={s.key}
                  role="img"
                  aria-label={label(i).join(', ')}
                  className="outline-none"
                  {...props(i)}
                >
                  <path
                    d={arcPath(C, C, OUTER, INNER, start, end)}
                    fill={categoryColor(s.name, order, s.isOther)}
                    fillRule="evenodd"
                    // A 2px surface gap between neighbours.
                    strokeWidth={2}
                    className="stroke-surface motion-safe:transition-opacity"
                    opacity={shown === null || shown === i ? 1 : 0.55}
                  />
                  {focused === i && (
                    <path
                      d={arcPath(C, C, OUTER + 5, OUTER + 2, start, end)}
                      className="fill-focus"
                      fillRule="evenodd"
                    />
                  )}
                </g>
              )
            })}
            <text
              aria-hidden
              x={C}
              y={C}
              dy="-0.5em"
              textAnchor="middle"
              className="fill-text-secondary text-xs"
            >
              Total
            </text>
            <text
              aria-hidden
              x={C}
              y={C}
              dy="1em"
              textAnchor="middle"
              className="fill-text-primary font-mono text-sm font-semibold"
            >
              {centerMoney(total, currency, locale)}
            </text>
          </svg>
          {shown !== null && drawn[shown] && (
            <Tooltip
              {...tooltipProps}
              x={C + OUTER * Math.sin(arcs[shown].mid)}
              y={C - OUTER * Math.cos(arcs[shown].mid)}
              width={SIZE}
              lines={label(shown)}
            />
          )}
        </div>
        {/* The legend repeats each drawn slice's name for sighted readers
            (hidden from assistive tech, which reads the slices). A slice
            too small to draw has its row as the focusable mark instead. */}
        {/* Grows beside the donut when there's room, wraps below it when
            not, and never forces the page wider (320px, 200% text). */}
        <div className="min-w-0 flex-[1_1_12rem] space-y-1.5 text-sm">
          {slices.map((s, i) => {
            const zero = !drawn[i]
            return (
              <div
                key={s.key}
                className="flex flex-wrap items-center gap-x-2 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                {...(zero
                  ? {
                      role: 'img',
                      'aria-label': label(i).join(', '),
                      ...props(i),
                    }
                  : { 'aria-hidden': true })}
              >
                <span
                  className="size-3 shrink-0 rounded-sm"
                  style={{
                    background: categoryColor(s.name, order, s.isOther),
                  }}
                />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  {s.name}
                </span>
                {/* Amounts keep at least ~10 characters a line before an
                    extreme figure wraps (overflow-wrap would otherwise let
                    it shrink to one character). */}
                <span className="flex min-w-[min(100%,14ch)] flex-1 justify-end gap-2 font-mono text-text-secondary tabular-nums">
                  <span className="min-w-0 text-right [overflow-wrap:anywhere]">
                    {money(s.total, currency, locale)}
                  </span>
                  <span className="w-12 shrink-0 text-right">
                    {percent(s.fraction)}
                  </span>
                </span>
              </div>
            )
          })}
          {/* The exact total; the ring's centre may show it shortened. */}
          <div
            aria-hidden
            className="flex flex-wrap gap-x-2 border-t border-border-subtle pt-1.5 font-semibold"
          >
            <span className="flex-1">Total</span>
            <span className="ml-auto min-w-0 font-mono [overflow-wrap:anywhere] tabular-nums">
              {money(total, currency, locale)}
            </span>
          </div>
        </div>
      </div>
    </ChartFrame>
  )
}
