'use client'

import { useNumberLocale } from '@/lib/money/number-locale'
import { useEffect, useId, useRef } from 'react'
import { formatMoney } from '@/lib/money/format'
import { amountMinor, draftCurrency } from '@/lib/expenses/draft'
import type { DraftField } from '@/lib/expenses/types'
import { CurrencySelect, RatePreview } from '../fx/rate-fields'
import { Avatar } from '../money'
import { useEntry } from './entry-provider'
import { METHOD_LABEL, SplitMethod } from './split-method'

const input =
  'min-h-11 w-full rounded-md border border-border bg-surface px-3 text-text-primary aria-invalid:border-error'
const chip =
  'inline-flex min-h-11 items-center gap-2 rounded-full border border-border ps-2 pe-4 text-sm font-semibold has-checked:border-accent has-checked:bg-accent-subtle has-focus-visible:outline-2 has-focus-visible:outline-focus'

/**
 * The add-expense form. Fast path first (amount, description, Save);
 * everything with a good default sits in Details. Every control has a
 * label; errors are tied to their control (aria-describedby) and focus
 * moves to the first one after a failed submit (Details opens first when
 * that field is inside it).
 *
 * While a save is in flight the draft is frozen (text read-only, choices
 * disabled): a success resets it, which would silently drop edits typed
 * meanwhile. Close (in the sheet, outside the form) stays live.
 */
export function ExpenseForm() {
  const locale = useNumberLocale()
  const e = useEntry()
  const { ctx, draft, errors } = e
  const uid = useId()
  const fid = (f: DraftField) => `${uid}-${f}`
  const err = (f: DraftField) =>
    errors[f]
      ? { 'aria-invalid': true, 'aria-describedby': `${fid(f)}-error` }
      : {}
  const formRef = useRef<HTMLFormElement>(null)
  const submitRef = useRef<HTMLButtonElement>(null)

  // Focus a field when asked, once per request: toggling Details later
  // must not pull focus back to an old error. Details opens in the same
  // update as the request, so the field is visible by now.
  const handled = useRef(0)
  useEffect(() => {
    const request = e.focusRequest
    if (!request || request.seq === handled.current) return
    handled.current = request.seq
    formRef.current
      ?.querySelector<HTMLElement>(`[data-field="${request.field}"]`)
      ?.focus()
  }, [e.focusRequest])

  // A restored unconfirmed save can name members removed since: they stay
  // listed (and chosen), marked, so the form shows what Try again sends.
  const shown = ctx.members.filter(
    (m) =>
      m.active || m.id === draft.payerId || draft.participantIds.includes(m.id),
  )
  const label = (m: { name: string; active: boolean }) =>
    m.active ? m.name : `${m.name} (no longer in the group)`
  const name = (id: string) => ctx.members.find((m) => m.id === id)?.name ?? ''
  const selected = draft.participantIds.length
  // The expense's own currency (#12): shares and the amount are in it.
  const currency = draftCurrency(draft, ctx)
  const foreign = e.rate?.kind === 'foreign'
  const convertedId = `${fid('amount')}-converted`
  const amountDescribedBy =
    [errors.amount && `${fid('amount')}-error`, foreign && convertedId]
      .filter(Boolean)
      .join(' ') || undefined

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault()
        e.submit()
      }}
      className="flex flex-col gap-4"
      aria-busy={e.saving || undefined}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={fid('amount')} className="text-sm font-semibold">
          Amount
        </label>
        <div className="flex items-center gap-2">
          <input
            id={fid('amount')}
            data-field="amount"
            inputMode="decimal"
            autoComplete="off"
            className={`${input} text-lg`}
            value={draft.amount}
            readOnly={e.saving}
            onChange={(ev) => e.setField('amount', ev.target.value)}
            aria-invalid={errors.amount ? true : undefined}
            aria-describedby={amountDescribedBy}
          />
          {e.rate ? (
            <CurrencySelect
              id={fid('currency')}
              value={currency}
              disabled={e.saving}
              invalid={Boolean(errors.currency)}
              describedBy={
                errors.currency ? `${fid('currency')}-error` : undefined
              }
              onChange={(c) =>
                e.setField('currency', c === ctx.currency ? undefined : c)
              }
            />
          ) : (
            // An edit keeps its currency (#20 decides cross-currency edits).
            <span className="shrink-0 rounded-md bg-bg-tertiary px-3 py-2 text-sm font-semibold">
              {currency}
            </span>
          )}
        </div>
        <FieldError id={`${fid('amount')}-error`} text={errors.amount} />
        <FieldError id={`${fid('currency')}-error`} text={errors.currency} />
        {e.rate && (
          <RatePreview
            idBase={uid}
            view={e.rate}
            from={currency}
            to={ctx.currency}
            minorFrom={amountMinor(draft, ctx)}
            locale={locale}
            manualRate={draft.manualRate ?? ''}
            disabled={e.saving}
            error={errors.rate}
            convertedId={convertedId}
            onManualRate={(text) => e.setField('manualRate', text)}
          />
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={fid('description')} className="text-sm font-semibold">
          Description
        </label>
        <input
          id={fid('description')}
          data-field="description"
          autoComplete="off"
          maxLength={200}
          className={input}
          value={draft.description}
          readOnly={e.saving}
          onChange={(ev) => e.setField('description', ev.target.value)}
          {...err('description')}
        />
        <FieldError
          id={`${fid('description')}-error`}
          text={errors.description}
        />
      </div>

      <section
        aria-label="Split preview"
        className="rounded-md bg-bg-secondary p-3 text-sm"
      >
        {e.preview ? (
          <ul className="flex flex-col gap-1">
            {e.preview.map((s) => (
              <li key={s.memberId} className="flex justify-between">
                <span>
                  {name(s.memberId)}
                  {s.memberId === draft.payerId ? ' (paid)' : ''}
                </span>
                <span className="tabular-nums">
                  {formatMoney(s.minor, currency, locale)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-text-secondary">
            {draft.splitType !== 'equal' && e.preview === null && draft.amount
              ? 'Each share shows once the split adds up.'
              : 'Enter an amount to see each share.'}
          </p>
        )}
      </section>

      <details
        open={e.detailsOpen}
        onToggle={(ev) =>
          e.setDetailsOpen((ev.target as HTMLDetailsElement).open)
        }
        className="rounded-md border border-border-subtle"
      >
        <summary className="flex min-h-11 cursor-pointer items-center px-3 font-semibold">
          Details: {name(draft.payerId)} paid,{' '}
          {METHOD_LABEL[draft.splitType].toLowerCase()}, {selected} of{' '}
          {shown.length}
        </summary>
        <div className="flex flex-col gap-4 p-3">
          <fieldset
            aria-describedby={
              errors.payerId ? `${fid('payerId')}-error` : undefined
            }
          >
            <legend className="text-sm font-semibold">Paid by</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {shown.map((m, i) => (
                <label key={m.id} className={chip}>
                  <input
                    type="radio"
                    name={fid('payerId')}
                    className="sr-only"
                    checked={draft.payerId === m.id}
                    disabled={e.saving}
                    onChange={() => e.setField('payerId', m.id)}
                    data-field={i === 0 ? 'payerId' : undefined}
                  />
                  {m.avatar && <Avatar {...m.avatar} />}
                  {label(m)}
                </label>
              ))}
            </div>
            <FieldError id={`${fid('payerId')}-error`} text={errors.payerId} />
          </fieldset>

          <fieldset
            aria-describedby={[
              `${fid('participantIds')}-count`,
              errors.participantIds && `${fid('participantIds')}-error`,
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <legend className="text-sm font-semibold">
              {draft.splitType === 'equal'
                ? 'Split equally between'
                : 'Split between'}
            </legend>
            <p
              id={`${fid('participantIds')}-count`}
              aria-live="polite"
              className="text-sm text-text-secondary"
            >
              {selected} of {shown.length} selected
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {shown.map((m, i) => (
                <label key={m.id} className={chip}>
                  <input
                    type="checkbox"
                    className="sr-only"
                    checked={draft.participantIds.includes(m.id)}
                    disabled={e.saving}
                    onChange={(ev) =>
                      e.setField(
                        'participantIds',
                        ev.target.checked
                          ? [...draft.participantIds, m.id]
                          : draft.participantIds.filter((id) => id !== m.id),
                      )
                    }
                    data-field={i === 0 ? 'participantIds' : undefined}
                  />
                  {m.avatar && <Avatar {...m.avatar} />}
                  {label(m)}
                </label>
              ))}
            </div>
            <FieldError
              id={`${fid('participantIds')}-error`}
              text={errors.participantIds}
            />
          </fieldset>

          <SplitMethod errorId={`${fid('split')}-error`} />
          <FieldError id={`${fid('split')}-error`} text={errors.split} />

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor={fid('occurredOn')}
              className="text-sm font-semibold"
            >
              Date
            </label>
            <input
              id={fid('occurredOn')}
              data-field="occurredOn"
              type="date"
              max={ctx.today}
              className={input}
              value={draft.occurredOn}
              readOnly={e.saving}
              onChange={(ev) => e.setField('occurredOn', ev.target.value)}
              {...err('occurredOn')}
            />
            <FieldError
              id={`${fid('occurredOn')}-error`}
              text={errors.occurredOn}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor={fid('categoryId')}
              className="text-sm font-semibold"
            >
              Category
            </label>
            <select
              id={fid('categoryId')}
              data-field="categoryId"
              className={input}
              value={draft.categoryId}
              disabled={e.saving}
              onChange={(ev) => e.setField('categoryId', ev.target.value)}
              {...err('categoryId')}
            >
              {ctx.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <FieldError
              id={`${fid('categoryId')}-error`}
              text={errors.categoryId}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={fid('notes')} className="text-sm font-semibold">
              Notes (optional)
            </label>
            <textarea
              id={fid('notes')}
              data-field="notes"
              rows={2}
              className={`${input} py-2`}
              value={draft.notes}
              readOnly={e.saving}
              onChange={(ev) => e.setField('notes', ev.target.value)}
              {...err('notes')}
            />
            <FieldError id={`${fid('notes')}-error`} text={errors.notes} />
          </div>
        </div>
      </details>

      <FormStatus onKeepEditing={() => submitRef.current?.focus()} />

      {/* aria-disabled, not disabled: a disabled button drops focus to
          the body mid-save. A second press is ignored by submit(). */}
      <button
        ref={submitRef}
        type="submit"
        aria-disabled={e.saving || undefined}
        className="min-h-11 rounded-md bg-accent px-5 font-semibold text-white hover:bg-accent-hover aria-disabled:cursor-not-allowed aria-disabled:opacity-60 dark:text-bg-primary"
      >
        {e.saving
          ? 'Saving…'
          : e.unconfirmed
            ? 'Try again'
            : e.mode === 'edit'
              ? 'Save changes'
              : 'Save expense'}
      </button>
    </form>
  )
}

function FieldError({ id, text }: { id: string; text?: string }) {
  return text ? (
    <p id={id} className="text-sm text-error">
      {text}
    </p>
  ) : null
}

/** Whole-form messages: unconfirmed save, stale group, confirm-new. */
function FormStatus({ onKeepEditing }: { onKeepEditing: () => void }) {
  const e = useEntry()
  if (e.confirmingNew) return <ConfirmNew onKeepEditing={onKeepEditing} />
  if (!e.formMessage && !e.stale && !(e.unconfirmed && !e.saving)) return null
  return (
    <div className="flex flex-col gap-2 text-sm">
      {e.formMessage && (
        // Focusable: a refusal with no field to point at moves focus here.
        <p data-form-message tabIndex={-1} className="text-error">
          {e.formMessage}
        </p>
      )}
      {e.stale && (
        <button
          type="button"
          className="min-h-11 self-start rounded-md border border-border px-4 font-semibold"
          onClick={e.refreshGroup}
        >
          Refresh the group (keeps what you typed)
        </button>
      )}
      {e.unconfirmed && !e.saving && (
        <button
          type="button"
          className="min-h-11 self-start rounded-md px-4 font-semibold underline"
          onClick={e.discardUnconfirmed}
        >
          Discard the unconfirmed save
        </button>
      )}
    </div>
  )
}

/**
 * The save-as-new prompt. It appears in place of a save, so focus moves to
 * it (the provider also announces it); Keep editing hands focus back to
 * Save.
 */
function ConfirmNew({ onKeepEditing }: { onKeepEditing: () => void }) {
  const e = useEntry()
  const ref = useRef<HTMLDivElement>(null)
  const textId = useId()
  useEffect(() => ref.current?.focus(), [])
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="group"
      aria-label="Unconfirmed save"
      aria-describedby={textId}
      className="rounded-md border border-warning p-3 text-sm"
    >
      <p id={textId}>
        Your earlier save may have gone through. Saving these changes as a new
        expense could add it twice. Check the list first.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          className="min-h-11 rounded-md border border-border px-4 font-semibold"
          onClick={e.confirmNew}
        >
          Save as a new expense
        </button>
        <button
          type="button"
          className="min-h-11 rounded-md px-4 font-semibold"
          onClick={() => {
            e.cancelNew()
            onKeepEditing()
          }}
        >
          Keep editing
        </button>
      </div>
    </div>
  )
}
