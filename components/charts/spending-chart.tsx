'use client'

import { useNumberLocale } from '@/lib/money/number-locale'
import {
  expenseCount,
  money,
  moneyAxis,
  periodLabel,
  periodTick,
  toMajor,
} from '@/lib/charts/format'
import { linearScale } from '@/lib/charts/scale'
import type { SpendingSeries } from '@/lib/charts/shape'
import type { CurrencyCode } from '@/lib/money/currencies'
import { ChartFrame, DataTable, Tooltip } from './chart-frame'
import { useDataPoints, useWidth } from './use-data-points'

const HEIGHT = 240
const M = { top: 16, right: 16, bottom: 28, left: 56 }

/** Spending per period as a line over a light area, one point per period. */
export function SpendingChart({
  series,
  currency,
  emptyMessage,
}: {
  series: SpendingSeries
  currency: CurrencyCode
  /** Shown when there is nothing to chart. */
  emptyMessage?: string
}) {
  const locale = useNumberLocale()
  const { buckets, granularity } = series
  const [box, width] = useWidth(640)
  const { props, tooltipProps, shown, focused } = useDataPoints(buckets.length)

  const total = buckets.reduce((sum, b) => sum + b.total, 0n)
  const count = buckets.reduce((sum, b) => sum + b.count, 0)
  const peak = buckets.reduce<(typeof buckets)[number] | undefined>(
    (best, b) => (best && best.total >= b.total ? best : b),
    undefined,
  )
  const label = (i: number) => {
    const b = buckets[i]
    return [
      periodLabel(b, granularity),
      `${money(b.total, currency, locale)} · ${expenseCount(b.count)}`,
    ]
  }

  const summary =
    count === 0 || !peak
      ? 'No spending in this range.'
      : `${money(total, currency, locale)} across ${expenseCount(count)}. Highest ${granularity}: ${periodLabel(peak, granularity)}, ${money(peak.total, currency, locale)}.`

  const values = buckets.map((b) => toMajor(b.total, currency))
  const { ticks, labels: tickLabels } = moneyAxis(
    Math.max(0, ...values),
    currency,
    4,
    locale,
  )
  const y = linearScale([0, ticks.at(-1)!], [HEIGHT - M.bottom, M.top])
  const innerWidth = Math.max(0, width - M.left - M.right)
  const band = buckets.length ? innerWidth / buckets.length : 0
  const x = (i: number) => M.left + (i + 0.5) * band
  const points = values.map((v, i) => `${x(i)},${y(v)}`)
  const baseline = y(0)
  const everyNth = Math.max(1, Math.ceil(buckets.length / (innerWidth / 72)))

  return (
    <ChartFrame
      title="Spending over time"
      summary={summary}
      empty={buckets.length === 0}
      emptyMessage={emptyMessage}
      table={
        <DataTable
          caption="Spending over time"
          columns={['Period', 'Spent', 'Expenses']}
          rows={buckets.map((b) => [
            periodLabel(b, granularity),
            money(b.total, currency, locale),
            String(b.count),
          ])}
        />
      }
    >
      <div ref={box} className="relative h-60 w-full">
        <svg
          role="group"
          aria-label={`Spending per ${granularity}`}
          width="100%"
          height={HEIGHT}
          viewBox={`0 0 ${width} ${HEIGHT}`}
          className="block overflow-visible"
        >
          <g aria-hidden className="text-xs">
            {ticks.map((t, ti) => (
              <g key={t}>
                <line
                  x1={M.left}
                  x2={width - M.right}
                  y1={y(t)}
                  y2={y(t)}
                  className="stroke-border-subtle"
                />
                <text
                  x={M.left - 8}
                  y={y(t)}
                  dy="0.32em"
                  textAnchor="end"
                  className="fill-text-secondary font-mono"
                >
                  {tickLabels[ti]}
                </text>
              </g>
            ))}
            {buckets.map((b, i) =>
              i % everyNth === 0 ? (
                <text
                  key={b.start}
                  x={x(i)}
                  y={HEIGHT - 8}
                  textAnchor="middle"
                  className="fill-text-secondary"
                >
                  {periodTick(b, granularity)}
                </text>
              ) : null,
            )}
            <path
              d={`M ${x(0)},${baseline} L ${points.join(' L ')} L ${x(buckets.length - 1)},${baseline} Z`}
              className="fill-accent opacity-10"
            />
            <polyline
              points={points.join(' ')}
              fill="none"
              strokeWidth={2}
              strokeLinejoin="round"
              className="stroke-accent"
            />
          </g>
          {buckets.map((b, i) => (
            <g
              key={b.start}
              role="img"
              aria-label={label(i).join(', ')}
              className="cursor-default outline-none"
              {...props(i)}
            >
              {/* The whole column is the hit target, not just the dot. */}
              <rect
                x={M.left + i * band}
                y={M.top}
                width={band}
                height={HEIGHT - M.top - M.bottom}
                fill="transparent"
              />
              {shown === i && (
                <line
                  x1={x(i)}
                  x2={x(i)}
                  y1={M.top}
                  y2={baseline}
                  className="stroke-text-tertiary"
                  strokeDasharray="2 3"
                />
              )}
              <circle
                cx={x(i)}
                cy={y(values[i])}
                r={shown === i ? 5 : 3.5}
                strokeWidth={2}
                className="fill-surface stroke-accent motion-safe:transition-[r]"
              />
              {focused === i && (
                <circle
                  cx={x(i)}
                  cy={y(values[i])}
                  r={9}
                  fill="none"
                  strokeWidth={2}
                  className="stroke-focus"
                />
              )}
            </g>
          ))}
        </svg>
        {shown !== null && buckets[shown] && (
          <Tooltip
            {...tooltipProps}
            x={x(shown)}
            y={y(values[shown])}
            width={width}
            lines={label(shown)}
          />
        )}
      </div>
    </ChartFrame>
  )
}
