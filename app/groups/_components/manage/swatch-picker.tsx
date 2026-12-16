'use client'

import { SWATCHES } from '@/lib/groups/manage'

/**
 * The avatar colour as a radio group: each swatch announces its name
 * ("Teal"), and the colour never stands in for the member's name, which
 * is always shown beside it.
 */
export function SwatchPicker({
  name,
  value,
  onChange,
  error,
  errorId,
  disabled = false,
}: {
  name: string
  value: string
  onChange: (hex: string) => void
  disabled?: boolean
  error?: string
  errorId: string
}) {
  return (
    <fieldset
      disabled={disabled}
      aria-describedby={error ? errorId : undefined}
      aria-invalid={error ? true : undefined}
    >
      <legend className="text-sm font-semibold">Colour</legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {SWATCHES.map((s) => (
          <label
            key={s.hex}
            title={s.name}
            className="inline-flex size-11 cursor-pointer items-center justify-center rounded-full border-2 border-transparent has-checked:border-text-primary has-focus-visible:outline-2 has-focus-visible:outline-focus"
          >
            <input
              type="radio"
              name={name}
              value={s.hex}
              checked={value === s.hex}
              onChange={() => onChange(s.hex)}
              className="sr-only"
            />
            <span
              aria-hidden="true"
              className="size-8 rounded-full"
              style={{ backgroundColor: s.hex }}
            />
            <span className="sr-only">{s.name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
