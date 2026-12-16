'use client'

import { useNumberLocale } from '@/lib/money/number-locale'
import { useId } from 'react'
import { memberLabels, money, moneyAxis, toMajor } from '@/lib/charts/format'
import { linearScale } from '@/lib/charts/scale'
import type { MemberContribution } from '@/lib/charts/shape'
import { DELETED_ACCOUNT_MARK, memberName } from '@/lib/dashboard/present'
import type { CurrencyCode } from '@/lib/money/currencies'
import { ChartFrame, DataTable, Tooltip } from './chart-frame'
import { useDataPoints, useWidth } from './use-data-points'

const ROW = 52
const BAR = 16
const M = { top: 8, right: 24, bottom: 28, left: 104 }

/**
 * What each member paid out next to their share of the same expenses.
 * Paid is solid, share is hatched: the two read apart in greyscale, in
 * forced colours and for colour-blind readers, and the legend names both.
 */
export function MemberChart({
  rows,
  currency,
  emptyMessage,
}: {
  rows: readonly MemberContribution[]
  currency: CurrencyCode
  /** Shown when there is nothing to chart. */
  emptyMessage?: string
}) {
  const locale = useNumberLocale()
  const [box, width] = useWidth(640)
  const hatch = `hatch-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  // Two marks per member: paid at 2i, share at 2i + 1.
  const { props, tooltipProps, shown, focused } = useDataPoints(rows.length * 2)

  const height = M.top + rows.length * ROW + M.bottom
  const values = rows.flatMap((r) => [
    toMajor(r.paid, currency),
    toMajor(r.share, currency),
  ])
  const { ticks, labels: tickLabels } = moneyAxis(
    Math.max(0, ...values),
    currency,
    4,
    locale,
  )
  const x = linearScale([0, ticks.at(-1)!], [M.left, width - M.right])

  const label = (mark: number) => {
    const r = rows[Math.floor(mark / 2)]
    return mark % 2 === 0
      ? [memberName(r), `Paid ${money(r.paid, currency, locale)}`]
      : [memberName(r), `Share ${money(r.share, currency, locale)}`]
  }
  const barY = (mark: number) =>
    M.top + Math.floor(mark / 2) * ROW + 8 + (mark % 2) * (BAR + 4)

  const fronted = rows.reduce<MemberContribution | undefined>(
    (best, r) =>
      best && best.paid - best.share >= r.paid - r.share ? best : r,
    undefined,
  )
  const summary =
    fronted && fronted.paid > fronted.share
      ? `${memberName(fronted)} fronted the most: paid ${money(fronted.paid, currency, locale)} against a ${money(fronted.share, currency, locale)} share.`
      : 'Everyone paid exactly their share.'

  // Distinct short labels; the export (which has no tooltips) gets a key
  // with the full name of every member whose label was cut. A deleted
  // account's mark (#28) is a second axis line, never cut.
  const labels = memberLabels(rows.map((r) => r.name))
  const key = rows.flatMap((r, i) =>
    labels[i] === r.name ? [] : [{ label: `${labels[i]}: ${memberName(r)}` }],
  )

  return (
    <ChartFrame
      title="Paid vs share"
      summary={summary}
      empty={rows.every((r) => r.paid === 0n && r.share === 0n)}
      emptyMessage={emptyMessage}
      exportLegend={[
        { label: 'Paid', fill: 'var(--series-1)' },
        { label: 'Share', fill: `url(#${hatch})`, stroke: 'var(--series-2)' },
        ...key,
      ]}
      table={
        <DataTable
          caption="Paid vs share per member"
          columns={['Member', 'Paid', 'Share']}
          rows={rows.map((r) => [
            r.removed ? `${memberName(r)} (removed)` : memberName(r),
            money(r.paid, currency, locale),
            money(r.share, currency, locale),
          ])}
        />
      }
    >
      <ul aria-hidden className="mb-2 flex gap-4 text-sm text-text-secondary">
        <li className="flex items-center gap-2">
          <svg width="14" height="14">
            <rect width="14" height="14" rx="3" fill="var(--series-1)" />
          </svg>
          Paid
        </li>
        <li className="flex items-center gap-2">
          <svg width="14" height="14">
            <rect
              x="0.5"
              y="0.5"
              width="13"
              height="13"
              rx="3"
              fill={`url(#${hatch})`}
              stroke="var(--series-2)"
            />
          </svg>
          Share
        </li>
      </ul>
      <div ref={box} className="relative w-full" style={{ height }}>
        <svg
          role="group"
          aria-label="Paid and share per member"
          width="100%"
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="block overflow-visible"
        >
          <defs>
            <pattern
              id={hatch}
              width="6"
              height="6"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <rect width="6" height="6" fill="var(--series-2)" opacity="0.2" />
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="6"
                stroke="var(--series-2)"
                strokeWidth="3"
              />
            </pattern>
          </defs>
          <g aria-hidden className="text-xs">
            {ticks.map((t, ti) => (
              <g key={t}>
                <line
                  x1={x(t)}
                  x2={x(t)}
                  y1={M.top}
                  y2={height - M.bottom}
                  className="stroke-border-subtle"
                />
                <text
                  x={x(t)}
                  y={height - 8}
                  textAnchor="middle"
                  className="fill-text-secondary font-mono"
                >
                  {tickLabels[ti]}
                </text>
              </g>
            ))}
            {rows.map((r, i) => (
              <text
                key={r.memberId}
                x={M.left - 10}
                y={M.top + i * ROW + 8 + BAR + 2}
                dy={r.accountDeleted ? '-0.3em' : '0.32em'}
                textAnchor="end"
                className="fill-text-primary text-sm"
              >
                {labels[i]}
                {r.accountDeleted && (
                  <tspan
                    x={M.left - 10}
                    dy="1.3em"
                    className="fill-text-secondary text-xs"
                  >
                    {DELETED_ACCOUNT_MARK}
                  </tspan>
                )}
              </text>
            ))}
          </g>
          {values.map((v, mark) => {
            const w = Math.max(0, x(v) - M.left)
            const y = barY(mark)
            const share = mark % 2 === 1
            return (
              <g
                key={mark}
                role="img"
                aria-label={label(mark).join(', ')}
                className="outline-none"
                {...props(mark)}
              >
                {/* Hit target: the full row width, so a zero bar can be hovered. */}
                <rect
                  x={M.left}
                  y={y - 2}
                  width={Math.max(0, width - M.left - M.right)}
                  height={BAR + 4}
                  fill="transparent"
                />
                <rect
                  x={M.left}
                  y={y}
                  width={w}
                  height={BAR}
                  rx={3}
                  fill={share ? `url(#${hatch})` : 'var(--series-1)'}
                  stroke={share ? 'var(--series-2)' : undefined}
                  opacity={shown === null || shown === mark ? 1 : 0.6}
                  className="motion-safe:transition-opacity"
                />
                {focused === mark && (
                  <rect
                    x={M.left - 3}
                    y={y - 3}
                    width={w + 6}
                    height={BAR + 6}
                    rx={5}
                    fill="none"
                    strokeWidth={2}
                    className="stroke-focus"
                  />
                )}
              </g>
            )
          })}
        </svg>
        {shown !== null && values[shown] !== undefined && (
          <Tooltip
            {...tooltipProps}
            x={x(values[shown])}
            y={barY(shown)}
            width={width}
            lines={label(shown)}
          />
        )}
      </div>
    </ChartFrame>
  )
}
