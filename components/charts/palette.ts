/**
 * Chart colours. Seven categorical slots in a fixed order, checked with the
 * dataviz palette validator on this app's surfaces (light #ffffff, dark
 * #10141c): every adjacent pair stays apart for colour-blind readers
 * (CVD ΔE >= 10). In light mode four slots sit under 3:1 against the
 * surface, so every chart names its marks in text too (legend, labels,
 * table): colour is never the only cue.
 *
 * The variables are set on each chart's root; Tailwind needs the full class
 * names written out to generate them.
 */
export const SERIES_VARS = [
  '[--series-1:#257de0] dark:[--series-1:#338ced]',
  '[--series-2:#f47230] dark:[--series-2:#e76624]',
  '[--series-3:#00b894] dark:[--series-3:#00a888]',
  '[--series-4:#f2a600] dark:[--series-4:#d28e05]',
  '[--series-5:#ee7fac] dark:[--series-5:#e24d8b]',
  '[--series-6:#008a17] dark:[--series-6:#0aac23]',
  '[--series-7:#6a4ce2] dark:[--series-7:#9887ef]',
  '[--series-other:#7c8597] dark:[--series-other:#6b7588]',
].join(' ')

export const SLOT_COUNT = 7

/**
 * The colour of a category: its slot in `order`, so it keeps its colour
 * when a filter hides others (pass the unfiltered order). Past the seventh
 * slot, and for "Other", a neutral grey: hues are never cycled.
 */
export function categoryColor(
  name: string,
  order: readonly string[],
  isOther = false,
): string {
  const slot = isOther ? -1 : order.indexOf(name)
  return slot >= 0 && slot < SLOT_COUNT
    ? `var(--series-${slot + 1})`
    : 'var(--series-other)'
}
