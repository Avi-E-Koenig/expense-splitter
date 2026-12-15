'use client'

import { useId, useRef, useState, type ReactNode } from 'react'
import { exportFileName, exportHeader } from '@/lib/charts/export'
import { useChartExport } from './export-context'
import {
  buildExportSvg,
  cloneWithStyles,
  downloadPng,
  resolveColor,
  type LegendRow,
} from './export-png'
import { SERIES_VARS } from './palette'

interface ChartFrameProps {
  title: string
  /** The chart's point in one sentence: its text equivalent. */
  summary: string
  /** The same data as a table: the chart's full text alternative. */
  table: ReactNode
  children: ReactNode
  empty?: boolean
  /** Shown instead of the chart when there is nothing to draw. */
  emptyMessage?: string
  /** Legend rows drawn under the chart in an exported PNG. */
  exportLegend?: readonly LegendRow[]
}

/**
 * A chart as a <figure>: the title and a one-line summary as its caption,
 * the drawing, a button that shows the same data as a table and, inside a
 * ChartExportProvider, one that downloads the chart as a labelled PNG.
 */
export function ChartFrame({
  title,
  summary,
  table,
  children,
  empty = false,
  emptyMessage = 'No expenses match these filters.',
  exportLegend = [],
}: ChartFrameProps) {
  const [open, setOpen] = useState(false)
  const [exportState, setExportState] = useState<'idle' | 'busy' | 'failed'>(
    'idle',
  )
  const titleId = useId()
  const tableId = useId()
  const figure = useRef<HTMLElement>(null)
  const info = useChartExport()

  async function exportPng() {
    const root = figure.current
    const chart = root?.querySelector<SVGSVGElement>('svg[role="group"]')
    if (!info || !root || !chart) return
    setExportState('busy')
    try {
      const box = chart.getBoundingClientRect()
      const caption = root.querySelector('figcaption')
      const colors = {
        surface: getComputedStyle(root).backgroundColor,
        text: getComputedStyle(caption?.querySelector('h3') ?? root).color,
        muted: getComputedStyle(caption?.querySelector('p') ?? root).color,
      }
      const legend = exportLegend.map((row) => ({
        ...row,
        fill: row.fill && resolveColor(root, row.fill),
        stroke: row.stroke && resolveColor(root, row.stroke),
      }))
      const { svg, width, height } = buildExportSvg(
        document,
        cloneWithStyles(chart),
        { width: box.width, height: box.height },
        exportHeader(info, title),
        legend,
        colors,
      )
      await downloadPng(svg, width, height, exportFileName(info, title))
      setExportState('idle')
    } catch {
      setExportState('failed')
    }
  }

  return (
    <figure
      ref={figure}
      aria-labelledby={titleId}
      className={`${SERIES_VARS} min-w-0 rounded-lg border border-border bg-surface p-4`}
    >
      <figcaption className="mb-3">
        <h3 id={titleId} className="text-base font-semibold">
          {title}
        </h3>
        <p className="text-sm text-text-secondary">{summary}</p>
      </figcaption>
      {empty ? (
        <p className="py-8 text-center text-sm text-text-secondary">
          {emptyMessage}
        </p>
      ) : (
        <>
          {children}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-expanded={open}
              aria-controls={tableId}
              onClick={() => setOpen((o) => !o)}
              className="min-h-11 rounded-md px-2 text-sm font-medium text-accent hover:bg-bg-tertiary"
            >
              {open ? 'Hide table' : 'Show as table'}
            </button>
            {info && (
              <button
                type="button"
                onClick={exportPng}
                disabled={exportState === 'busy'}
                aria-label={`Export PNG: ${title}`}
                className="min-h-11 rounded-md px-2 text-sm font-medium text-accent hover:bg-bg-tertiary disabled:opacity-60"
              >
                Export PNG
              </button>
            )}
            <p role="status" className="text-sm text-error">
              {exportState === 'failed' ? 'Couldn’t export the image.' : ''}
            </p>
          </div>
          {/* A data table may scroll sideways when narrow (WCAG 1.4.10
              exempts two-dimensional tables); the scroller takes focus so
              keyboard users can scroll it. */}
          <div
            id={tableId}
            hidden={!open}
            role="region"
            aria-label={`${title}: table`}
            tabIndex={0}
            className="mt-2 overflow-x-auto rounded-sm focus-visible:outline-2 focus-visible:outline-focus"
          >
            {table}
          </div>
        </>
      )}
    </figure>
  )
}

/** A plain data table with a caption, numbers right-aligned in tabular figures. */
export function DataTable({
  caption,
  columns,
  rows,
}: {
  caption: string
  columns: readonly string[]
  rows: readonly (readonly string[])[]
}) {
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr className="border-b border-border text-text-secondary">
          {columns.map((column, i) => (
            <th
              key={column}
              scope="col"
              className={`py-1.5 font-medium ${i === 0 ? 'text-left' : 'text-right'}`}
            >
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {/* Index keys: names can repeat (two members called Sam). */}
        {rows.map((row, r) => (
          <tr key={r} className="border-b border-border-subtle">
            {row.map((cell, i) =>
              i === 0 ? (
                <th
                  key={i}
                  scope="row"
                  className="py-1.5 text-left font-normal [overflow-wrap:anywhere]"
                >
                  {cell}
                </th>
              ) : (
                <td
                  key={i}
                  className="py-1.5 text-right font-mono [overflow-wrap:anywhere] tabular-nums"
                >
                  {cell}
                </td>
              ),
            )}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/**
 * The tooltip: a visual copy of the focused or hovered mark's accessible
 * name, so it is hidden from assistive tech (they read the name itself).
 * It takes the pointer, so it can be hovered (WCAG 1.4.13).
 * Positioned in the chart's own pixels; it never takes layout space.
 */
export function Tooltip({
  x,
  y,
  width,
  lines,
  onPointerEnter,
  onPointerLeave,
}: {
  x: number
  y: number
  width: number
  lines: readonly string[]
  onPointerEnter?: () => void
  onPointerLeave?: () => void
}) {
  // Keep a ~160px box inside the chart, and below a mark near the top so
  // it never covers the caption.
  const left = Math.max(80, Math.min(width - 80, x))
  const below = y < 64
  return (
    <div
      aria-hidden
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      className={`absolute z-10 -translate-x-1/2 rounded-md border border-border bg-surface px-2 py-1 text-sm whitespace-nowrap shadow-md ${below ? '' : '-translate-y-full'}`}
      style={{ left, top: below ? y + 14 : y - 8 }}
    >
      <div className="font-medium">{lines[0]}</div>
      {lines.slice(1).map((line, i) => (
        <div key={i} className="font-mono text-text-secondary tabular-nums">
          {line}
        </div>
      ))}
    </div>
  )
}
