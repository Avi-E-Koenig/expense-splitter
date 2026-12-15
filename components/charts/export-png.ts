'use client'

/**
 * Chart → PNG in the browser, with no dependency: clone the chart's SVG
 * with its computed styles inlined (so theme colours and CSS variables
 * survive outside the page), put a header and the legend around it, draw
 * that SVG onto a canvas and download the result.
 *
 * Text from data (the group's name, category names) is only ever set with
 * textContent on SVG text nodes, never parsed as markup. The image can't
 * load the page's web fonts, so it uses the system sans.
 */

import { wrapText, xmlSafe } from '@/lib/charts/export'

const SVG_NS = 'http://www.w3.org/2000/svg'
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
const MONO = 'ui-monospace, "SF Mono", Menlo, monospace'

// What a chart's look depends on; everything else is layout the clone
// keeps from its attributes.
const STYLE_PROPS = [
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'stroke-linejoin',
  'opacity',
  'font-size',
  'font-weight',
  'text-anchor',
  'dominant-baseline',
] as const

export interface LegendRow {
  label: string
  /** A colour, `var(--…)` (resolved against the chart) or `url(#…)`;
   * none for a text-only row (a key). */
  fill?: string
  stroke?: string
}

/** Width in px of `text` at a font size and weight. */
export type FontMeasure = (text: string, size: number, weight: number) => number

/**
 * Measures with a canvas in the sans the PNG uses. Where there is no
 * canvas (tests), a generous estimate: wide enough never to under-wrap.
 */
export function canvasMeasure(): FontMeasure {
  const context =
    typeof document === 'undefined'
      ? null
      : document.createElement('canvas').getContext?.('2d')
  if (!context) return (text, size) => [...text].length * size * 0.62
  return (text, size, weight) => {
    context.font = `${weight} ${size}px ${FONT}`
    return context.measureText(text).width
  }
}

export interface ExportColors {
  surface: string
  text: string
  muted: string
}

/** `var(--series-1)` → its computed value on `scope`; others unchanged. */
export function resolveColor(scope: Element, value: string): string {
  const match = /^var\((--[\w-]+)\)$/.exec(value.trim())
  if (!match) return value
  return getComputedStyle(scope).getPropertyValue(match[1]).trim() || value
}

function el<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(SVG_NS, tag)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v))
  return node
}

function text(
  doc: Document,
  content: string,
  attrs: Record<string, string | number>,
): SVGTextElement {
  const node = el(doc, 'text', { 'font-family': FONT, ...attrs })
  // Never innerHTML: content comes from data. xmlSafe drops characters
  // XML can't hold, which would stop the SVG decoding at all.
  node.textContent = xmlSafe(content)
  return node
}

/** A copy of `source` with computed styles inlined and focus/a11y bits dropped. */
export function cloneWithStyles(source: SVGSVGElement): SVGSVGElement {
  const clone = source.cloneNode(true) as SVGSVGElement
  const from = [source, ...source.querySelectorAll('*')]
  const to = [clone, ...clone.querySelectorAll('*')]
  from.forEach((node, i) => {
    const target = to[i] as SVGElement
    const style = getComputedStyle(node)
    for (const prop of STYLE_PROPS) {
      const value = style.getPropertyValue(prop)
      if (value) target.style.setProperty(prop, value)
    }
    const family = style.getPropertyValue('font-family')
    if (node.localName === 'text') {
      target.style.setProperty(
        'font-family',
        /mono/i.test(family) ? MONO : FONT,
      )
    }
    for (const attr of ['tabindex', 'role', 'aria-label', 'aria-hidden']) {
      target.removeAttribute(attr)
    }
    target.removeAttribute('class')
  })
  // Chart text comes from data too (names, categories).
  const walker = clone.ownerDocument.createTreeWalker(
    clone,
    NodeFilter.SHOW_TEXT,
  )
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    node.textContent = xmlSafe(node.textContent ?? '')
  }
  return clone
}

const PAD = 24
const SWATCH = 12
const LEGEND_TEXT = 13
const LEGEND_LINE = 18

// The header's three lines: [font size, weight, colour key].
const HEADER_STYLES = [
  [20, 700, 'text'],
  [15, 600, 'text'],
  [13, 400, 'muted'],
] as const

/**
 * The export image as an SVG document: the header (group, chart, currency
 * and range), the chart, and its legend, on the theme's surface colour.
 * Header and legend text is measured and wrapped to the image's width, and
 * the image grows as tall as the text needs.
 */
export function buildExportSvg(
  doc: Document,
  chart: SVGSVGElement,
  chartSize: { width: number; height: number },
  header: readonly [string, string, string],
  legend: readonly LegendRow[],
  colors: ExportColors,
  measure: FontMeasure = canvasMeasure(),
): { svg: SVGSVGElement; width: number; height: number } {
  const width = Math.ceil(Math.max(chartSize.width, 360) + 2 * PAD)
  const textWidth = width - 2 * PAD
  const nodes: SVGElement[] = []
  let y = PAD

  header.forEach((line, i) => {
    const [size, weight, ink] = HEADER_STYLES[i]
    const lineHeight = Math.round(size * 1.3)
    for (const part of wrapText(xmlSafe(line), textWidth, (t) =>
      measure(t, size, weight),
    )) {
      y += lineHeight
      nodes.push(
        text(doc, part, {
          x: PAD,
          // Baseline about a fifth of a line above the line's bottom.
          y: y - Math.round(lineHeight * 0.22),
          'font-size': size,
          'font-weight': weight,
          fill: colors[ink],
        }),
      )
    }
    if (i === 0) y += 4
  })
  y += 16

  chart.setAttribute('x', String(PAD))
  chart.setAttribute('y', String(y))
  chart.setAttribute('width', String(chartSize.width))
  chart.setAttribute('height', String(chartSize.height))
  chart.setAttribute('overflow', 'visible')
  nodes.push(chart)
  y += chartSize.height + (legend.length ? 16 : 0)

  for (const row of legend) {
    const indent = row.fill ? SWATCH + 8 : 0
    const lines = wrapText(xmlSafe(row.label), textWidth - indent, (t) =>
      measure(t, LEGEND_TEXT, 400),
    )
    if (row.fill) {
      nodes.push(
        el(doc, 'rect', {
          x: PAD,
          y: y + 3,
          width: SWATCH,
          height: SWATCH,
          rx: 2,
          fill: row.fill,
          ...(row.stroke ? { stroke: row.stroke } : {}),
        }),
      )
    }
    lines.forEach((part, i) => {
      nodes.push(
        text(doc, part, {
          x: PAD + indent,
          y: y + 13 + i * LEGEND_LINE,
          'font-size': LEGEND_TEXT,
          fill: colors.text,
        }),
      )
    })
    y += lines.length * LEGEND_LINE + 4
  }

  const height = Math.ceil(y + PAD)
  const svg = el(doc, 'svg', {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
  })
  svg.append(el(doc, 'rect', { width, height, fill: colors.surface }), ...nodes)
  return { svg, width, height }
}

/** Draws the SVG on a canvas at `scale` and downloads it as a PNG. */
export async function downloadPng(
  svg: SVGSVGElement,
  width: number,
  height: number,
  fileName: string,
  scale = 2,
): Promise<void> {
  const xml = new XMLSerializer().serializeToString(svg)
  const svgUrl = URL.createObjectURL(
    new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }),
  )
  try {
    const image = new Image()
    image.src = svgUrl
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = width * scale
    canvas.height = height * scale
    const context = canvas.getContext('2d')
    if (!context) throw new Error('No 2D canvas')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const png = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Empty PNG'))),
        'image/png',
      ),
    )
    const pngUrl = URL.createObjectURL(png)
    const link = document.createElement('a')
    link.href = pngUrl
    link.download = fileName
    document.body.append(link)
    link.click()
    link.remove()
    // Let the download start before the URL goes.
    setTimeout(() => URL.revokeObjectURL(pngUrl), 10_000)
  } finally {
    URL.revokeObjectURL(svgUrl)
  }
}
