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
  /** A colour, `var(--…)` (resolved against the chart) or `url(#…)`. */
  fill: string
  stroke?: string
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
  node.textContent = content // never innerHTML: content comes from data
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
  return clone
}

const PAD = 24
const HEADER = 78
const LEGEND_ROW = 22

/**
 * The export image as an SVG document: the header (group, chart, currency
 * and range), the chart, and its legend, on the theme's surface colour.
 */
export function buildExportSvg(
  doc: Document,
  chart: SVGSVGElement,
  chartSize: { width: number; height: number },
  header: readonly [string, string, string],
  legend: readonly LegendRow[],
  colors: ExportColors,
): { svg: SVGSVGElement; width: number; height: number } {
  const width = Math.ceil(Math.max(chartSize.width, 360) + 2 * PAD)
  const legendTop = PAD + HEADER + chartSize.height + (legend.length ? 16 : 0)
  const height = Math.ceil(legendTop + legend.length * LEGEND_ROW + PAD)

  const svg = el(doc, 'svg', {
    xmlns: SVG_NS,
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
  })
  svg.append(el(doc, 'rect', { width, height, fill: colors.surface }))
  svg.append(
    text(doc, header[0], {
      x: PAD,
      y: PAD + 18,
      'font-size': 20,
      'font-weight': 700,
      fill: colors.text,
    }),
    text(doc, header[1], {
      x: PAD,
      y: PAD + 42,
      'font-size': 15,
      'font-weight': 600,
      fill: colors.text,
    }),
    text(doc, header[2], {
      x: PAD,
      y: PAD + 62,
      'font-size': 13,
      fill: colors.muted,
    }),
  )

  chart.setAttribute('x', String(PAD))
  chart.setAttribute('y', String(PAD + HEADER))
  chart.setAttribute('width', String(chartSize.width))
  chart.setAttribute('height', String(chartSize.height))
  chart.setAttribute('overflow', 'visible')
  svg.append(chart)

  legend.forEach((row, i) => {
    const y = legendTop + i * LEGEND_ROW
    svg.append(
      el(doc, 'rect', {
        x: PAD,
        y,
        width: 12,
        height: 12,
        rx: 2,
        fill: row.fill,
        ...(row.stroke ? { stroke: row.stroke } : {}),
      }),
      text(doc, row.label, {
        x: PAD + 20,
        y: y + 10,
        'font-size': 13,
        fill: colors.text,
      }),
    )
  })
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
