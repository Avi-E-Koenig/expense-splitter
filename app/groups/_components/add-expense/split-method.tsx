'use client'

import { useId } from 'react'
import type { SplitType } from '@/lib/expenses/split-contract'
import { participantsInOrder, splitState } from '@/lib/expenses/split-draft'
import { draftCurrency } from '@/lib/expenses/draft'
import { useEntry } from './entry-provider'

export const METHOD_LABEL: Record<SplitType, string> = {
  equal: 'Split equally',
  exact: 'Split by exact amounts',
  percentage: 'Split by percentages',
  shares: 'Split by shares',
}
const OPTION_LABEL: Record<SplitType, string> = {
  equal: 'Equally',
  exact: 'Exact amounts',
  percentage: 'Percentages',
  shares: 'Shares',
}

/** The noun after each name, so "Alex" alone never labels two controls. */
const NOUN: Record<Exclude<SplitType, 'equal'>, string> = {
  exact: 'amount',
  percentage: 'percentage',
  shares: 'shares',
}

const input =
  'min-h-11 w-28 rounded-md border border-border bg-surface px-3 text-right text-text-primary tabular-nums aria-invalid:border-error'
// The group is an auto-fit grid of 8rem columns: as text grows (200%) or
// the sheet narrows (320px) it drops to fewer columns instead of clipping.
const segment =
  'inline-flex min-h-11 items-center justify-center rounded px-1 text-center hyphens-auto [overflow-wrap:anywhere] text-sm font-semibold has-checked:bg-accent has-checked:text-white has-focus-visible:outline-2 has-focus-visible:outline-focus dark:has-checked:text-bg-primary'

/**
 * How the expense is split (#10). "Split equally ▾" discloses a segmented
 * control: native radios, so arrow keys move the selection and a screen
 * reader announces it ("Shares, radio button, 4 of 4, checked") as the
 * APG radio group pattern asks. A non-equal method adds an input per
 * participant (each share shows in the Split preview above) and a live allocated/remaining readout; every input is tied
 * to its own message, the readout and the totals message.
 */
export function SplitMethod({ errorId }: { errorId: string }) {
  const e = useEntry()
  const { ctx, draft, errors } = e
  const uid = useId()
  const methods = ctx.splitTypes ?? ['equal']
  if (methods.length < 2) return null

  const panelId = `${uid}-methods`
  const readoutId = `${uid}-readout`
  const state = splitState(draft, ctx)
  const type = draft.splitType
  const members = participantsInOrder(draft, ctx)
  const hasMemberErrors = Object.keys(state.memberErrors).length > 0
  // A failed save focuses the first input that is wrong (or the first one,
  // for a totals problem).
  const focusId =
    members.find((m) => state.memberErrors[m.id])?.id ?? members[0]?.id
  const suffix =
    type === 'exact'
      ? draftCurrency(draft, ctx)
      : type === 'percentage'
        ? '%'
        : 'shares'

  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        aria-expanded={e.splitOpen}
        aria-controls={panelId}
        onClick={() => e.setSplitOpen(!e.splitOpen)}
        className="min-h-11 self-start rounded-md border border-border px-4 font-semibold"
      >
        {METHOD_LABEL[type]} <span aria-hidden="true">▾</span>
      </button>
      <div id={panelId} hidden={!e.splitOpen} className="flex flex-col gap-3">
        <div
          role="radiogroup"
          aria-label="Split method"
          className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-1 rounded-md border border-border p-1"
        >
          {methods.map((m) => (
            <label key={m} className={segment}>
              <input
                type="radio"
                name={`${uid}-method`}
                className="sr-only"
                checked={type === m}
                disabled={e.saving}
                onChange={() => e.setSplitType(m)}
              />
              {OPTION_LABEL[m]}
            </label>
          ))}
        </div>

        {type !== 'equal' && (
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-semibold">
              {OPTION_LABEL[type]} for each person
            </legend>
            {members.map((m) => {
              const id = `${uid}-${m.id}`
              const memberError = errors.split
                ? state.memberErrors[m.id]
                : undefined
              // A value that can't be read marks its own input; a totals
              // problem (no value is wrong alone) marks them all.
              const invalid = errors.split
                ? Boolean(memberError) || !hasMemberErrors
                : false
              return (
                <div key={m.id} className="flex flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <label htmlFor={id} className="min-w-0 flex-1 truncate">
                      {m.name}
                    </label>
                    <input
                      id={id}
                      aria-label={`${m.name} ${NOUN[type]}`}
                      data-field={m.id === focusId ? 'split' : undefined}
                      inputMode={type === 'shares' ? 'numeric' : 'decimal'}
                      autoComplete="off"
                      placeholder="0"
                      className={input}
                      value={draft.splitInputs[m.id] ?? ''}
                      readOnly={e.saving}
                      onChange={(ev) =>
                        e.setField('splitInputs', {
                          ...draft.splitInputs,
                          [m.id]: ev.target.value,
                        })
                      }
                      aria-invalid={invalid}
                      aria-describedby={[
                        memberError && `${id}-error`,
                        readoutId,
                        errors.split && errorId,
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    />
                    <span className="w-14 text-sm text-text-secondary">
                      {suffix}
                    </span>
                  </div>
                  {memberError && (
                    <p id={`${id}-error`} className="text-sm text-error">
                      {memberError}
                    </p>
                  )}
                </div>
              )
            })}
            <p
              id={readoutId}
              aria-live="polite"
              className="text-sm text-text-secondary"
            >
              {state.readout}
            </p>
          </fieldset>
        )}
      </div>
    </div>
  )
}
