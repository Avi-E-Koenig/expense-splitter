'use client'

import { useRouter } from 'next/navigation'
import { useId, useRef, useState, type FormEvent } from 'react'
import { LIMITS, SWATCHES } from '@/lib/groups/manage'
import { createGroupAction } from '../../manage-actions'
import { SwatchPicker } from './swatch-picker'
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
 * Create a group (#16): its name, an optional description, its currency,
 * and you as its first member (your name here and a colour). On success
 * it opens the new group, whose welcome says what to do next.
 */
export function NewGroupForm({
  userId,
  currencies,
  defaultCurrency = 'USD',
  defaultName,
}: {
  userId: string
  currencies: readonly string[]
  /** The user's default currency (#27); USD without one. */
  defaultCurrency?: string
  defaultName: string
}) {
  const id = useId()
  const fid = (f: string) => `${id}-${f}`
  const router = useRouter()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [currency, setCurrency] = useState<string>(defaultCurrency)
  const [ownerName, setOwnerName] = useState(defaultName)
  const [color, setColor] = useState<string>(SWATCHES[0].hex)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const write = useWrite(createGroupAction, userId)
  const fields = useRef<HTMLFormElement>(null)

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    const found: Record<string, string> = {}
    if (!name.trim()) found.name = 'Give the group a name.'
    if (!ownerName.trim()) found.ownerName = 'Enter your name.'
    setErrors(found)
    if (Object.keys(found).length > 0) {
      const first = found.name ? 'name' : 'ownerName'
      fields.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus()
      return
    }
    const outcome = await write.submit({
      p_name: name.trim(),
      p_description: description.trim() || null,
      p_currency: currency,
      p_owner_name: ownerName.trim(),
      p_avatar_color: color,
    })
    if (outcome.status === 'saved') {
      router.push(`/groups/${outcome.result.group_id}`)
    } else if (outcome.status === 'rejected' && outcome.field) {
      // A refusal for a field moves focus to it.
      fields.current
        ?.querySelector<HTMLElement>(`[name="${outcome.field}"]`)
        ?.focus()
    }
  }

  const refused = write.rejection
  const err = (f: 'name' | 'description' | 'currency' | 'color') =>
    errors[f] ?? (refused?.field === f ? refused.message : undefined)
  // Both names are checked here first (the RPC's NAME_INVALID can't tell
  // them apart), so a refusal left over points at the group's name.
  const ownerError = errors.ownerName
  const nameError = err('name')

  return (
    <form
      ref={fields}
      noValidate
      onSubmit={onSubmit}
      aria-labelledby={fid('title')}
      className={card}
    >
      <h2 id={fid('title')} className="sr-only">
        New group
      </h2>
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
          {...invalid(fid('name'), nameError)}
        />
        <FieldError id={`${fid('name')}-error`} text={nameError} />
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
          onChange={(e) => setCurrency(e.target.value)}
          className={input}
          aria-describedby={`${fid('currency')}-hint`}
          {...invalid(fid('currency'), err('currency'))}
        >
          {currencies.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <p
          id={`${fid('currency')}-hint`}
          className="text-sm text-text-secondary"
        >
          Balances are kept in this currency. You can change it until the first
          expense or payment.
        </p>
        <FieldError id={`${fid('currency')}-error`} text={err('currency')} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={fid('owner')} className="text-sm font-semibold">
          Your name in this group
        </label>
        <input
          id={fid('owner')}
          name="ownerName"
          value={ownerName}
          maxLength={LIMITS.memberName}
          autoComplete="name"
          onChange={(e) => setOwnerName(e.target.value)}
          className={input}
          {...invalid(fid('owner'), ownerError)}
        />
        <FieldError id={`${fid('owner')}-error`} text={ownerError} />
      </div>
      <SwatchPicker
        name="color"
        value={color}
        onChange={setColor}
        error={err('color')}
        errorId={`${fid('color')}-error`}
      />
      <FieldError id={`${fid('color')}-error`} text={err('color')} />
      <WriteStatus
        rejection={write.rejection}
        unconfirmed={write.unconfirmed}
      />
      <button type="submit" disabled={write.pending} className={primary}>
        {write.pending ? 'Creating…' : 'Create group'}
      </button>
    </form>
  )
}
