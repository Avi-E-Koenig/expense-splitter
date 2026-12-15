import type { InputHTMLAttributes } from 'react'

type Props = {
  label: string
  name: string
  /** Shown under the input and announced with it (aria-describedby). */
  error?: string
  hint?: string
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'name' | 'id'>

/** A labelled input whose hint and error are tied to it for screen readers. */
export function Field({ label, name, error, hint, ...input }: Props) {
  const id = `field-${name}`
  const describedBy =
    [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') ||
    undefined
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
      </label>
      <input
        id={id}
        name={name}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className="min-h-11 rounded-md border border-border bg-surface px-3 text-text-primary aria-invalid:border-error"
        {...input}
      />
      {hint && (
        <p id={`${id}-hint`} className="text-sm text-text-secondary">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-sm text-error">
          {error}
        </p>
      )}
    </div>
  )
}
