'use client'

import { useRouter } from 'next/navigation'
import { useId, useState, type FormEvent } from 'react'
import { LIMITS } from '@/lib/groups/manage'
import { updateGroupAction } from '../../manage-actions'
import {
  card,
  FieldError,
  input,
  invalid,
  primary,
  useWrite,
  WriteStatus,
} from './ui'

/**
 * The group's name, description and currency. The currency is locked
 * once the group has an expense or a payment; the select says why it is
 * disabled, and where the owner changes it then (#20's rebase).
 */
export function GroupDetailsForm({
  userId,
  group,
  currencies,
  currencyLocked,
  rebaseBelow = false,
}: {
  userId: string
  group: {
    id: string
    name: string
    description: string | null
    currency: string
  }
  currencies: readonly string[]
  currencyLocked: boolean
  /** #20: the Change currency section follows; the hint points to it. */
  rebaseBelow?: boolean
}) {
  const id = useId()
  const fid = (f: string) => `${id}-${f}`
  const router = useRouter()
  const [name, setName] = useState(group.name)
  const [description, setDescription] = useState(group.description ?? '')
  const [currency, setCurrency] = useState<string>(group.currency)
  const [nameError, setNameError] = useState<string>()
  const [saved, setSaved] = useState(false)
  const write = useWrite(updateGroupAction, userId)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaved(false)
    const form = event.currentTarget
    if (!name.trim()) {
      setNameError('Give the group a name.')
      form.querySelector<HTMLElement>('[name="name"]')?.focus()
      return
    }
    setNameError(undefined)
    const outcome = await write.submit({
      p_group_id: group.id,
      p_name: name.trim(),
      p_description: description.trim() || null,
      p_currency: currency,
    })
    if (outcome.status === 'saved') {
      setSaved(true)
      router.refresh()
    } else if (outcome.status === 'rejected' && outcome.field) {
      form.querySelector<HTMLElement>(`[name="${outcome.field}"]`)?.focus()
    }
  }

  const refused = write.rejection
  const err = (f: 'name' | 'description' | 'currency') =>
    (f === 'name' ? nameError : undefined) ??
    (refused?.field === f ? refused.message : undefined)

  return (
    <section aria-labelledby={fid('title')} className={card}>
      <h2 id={fid('title')} className="text-xl font-semibold">
        Details
      </h2>
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={fid('name')} className="text-sm font-semibold">
            Group name
          </label>
          <input
            id={fid('name')}
            name="name"
            value={name}
            maxLength={LIMITS.groupName}
            autoComplete="off"
            onChange={(e) => setName(e.target.value)}
            className={input}
            {...invalid(fid('name'), err('name'))}
          />
          <FieldError id={`${fid('name')}-error`} text={err('name')} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={fid('description')} className="text-sm font-semibold">
            Description <span className="font-normal">(optional)</span>
          </label>
          <textarea
            id={fid('description')}
            name="description"
            value={description}
            maxLength={LIMITS.description}
            rows={2}
            onChange={(e) => setDescription(e.target.value)}
            className={`${input} py-2`}
            {...invalid(fid('description'), err('description'))}
          />
          <FieldError
            id={`${fid('description')}-error`}
            text={err('description')}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={fid('currency')} className="text-sm font-semibold">
            Currency
          </label>
          <select
            id={fid('currency')}
            name="currency"
            value={currency}
            disabled={currencyLocked}
            onChange={(e) => setCurrency(e.target.value)}
            className={input}
            aria-describedby={
              [
                currencyLocked ? `${fid('currency')}-hint` : '',
                err('currency') ? `${fid('currency')}-error` : '',
              ]
                .filter(Boolean)
                .join(' ') || undefined
            }
            aria-invalid={err('currency') ? true : undefined}
          >
            {currencies.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          {currencyLocked && (
            <p
              id={`${fid('currency')}-hint`}
              className="text-sm text-text-secondary"
            >
              {rebaseBelow
                ? 'The group has expenses or payments, so change the currency under Change currency, below.'
                : 'The currency can’t change once the group has an expense or a payment.'}
            </p>
          )}
          <FieldError id={`${fid('currency')}-error`} text={err('currency')} />
        </div>
        <WriteStatus rejection={refused} unconfirmed={write.unconfirmed} />
        <div role="status" className="text-sm empty:hidden">
          {saved && !write.pending ? 'Saved.' : ''}
        </div>
        <button
          type="submit"
          disabled={write.pending}
          className={`${primary} self-start`}
        >
          {write.pending ? 'Saving…' : 'Save details'}
        </button>
      </form>
    </section>
  )
}
