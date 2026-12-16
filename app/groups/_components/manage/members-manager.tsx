'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { LIMITS, nextSwatch } from '@/lib/groups/manage'
import {
  addMemberAction,
  removeMemberAction,
  renameMemberAction,
  restoreMemberAction,
} from '../../manage-actions'
import { Avatar } from '../money'
import { SwatchPicker } from './swatch-picker'
import {
  card,
  FieldError,
  input,
  invalid,
  primary,
  secondary,
  useWrite,
  WriteStatus,
} from './ui'

export interface ManagedMember {
  id: string
  name: string
  color: string
  removed: boolean
  isYou: boolean
  /** The member's balance, formatted; null when it can't be shown. */
  balance: string | null
  /** Whether the balance is exactly zero (only then can they be removed). */
  settled: boolean
}

/**
 * The owner's member list (#16): add by name, rename, remove at a zero
 * balance (soft: their name stays in history), restore a removed one.
 * Adding a removed member's name restores them (the RPC does it); for a
 * removed member with an account it offers the restore by id instead.
 */
export function MembersManager({
  userId,
  groupId,
  members,
}: {
  userId: string
  groupId: string
  members: ManagedMember[]
}) {
  const id = useId()
  const active = members.filter((m) => !m.removed)
  const removed = members.filter((m) => m.removed)
  return (
    <section aria-labelledby={`${id}-title`} className={card}>
      <h2 id={`${id}-title`} className="text-xl font-semibold">
        Members
      </h2>
      <ul
        aria-label="Members in the group"
        className="divide-y divide-border-subtle"
      >
        {active.map((m) => (
          <MemberRow key={m.id} userId={userId} groupId={groupId} member={m} />
        ))}
      </ul>
      {removed.length > 0 && (
        <>
          <h3 className="font-semibold">Removed</h3>
          <p className="text-sm text-text-secondary">
            Their names stay on past expenses and payments.
          </p>
          <ul
            aria-label="Removed members"
            className="divide-y divide-border-subtle"
          >
            {removed.map((m) => (
              <MemberRow
                key={m.id}
                userId={userId}
                groupId={groupId}
                member={m}
              />
            ))}
          </ul>
        </>
      )}
      <AddMember
        userId={userId}
        groupId={groupId}
        usedColors={active.map((m) => m.color)}
        removed={removed}
      />
    </section>
  )
}

function MemberRow({
  userId,
  groupId,
  member: m,
}: {
  userId: string
  groupId: string
  member: ManagedMember
}) {
  const id = useId()
  const router = useRouter()
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(m.name)
  const [nameError, setNameError] = useState<string>()
  const renameButton = useRef<HTMLButtonElement>(null)
  const rename = useWrite(renameMemberAction, userId)
  const remove = useWrite(removeMemberAction, userId)
  const restore = useWrite(restoreMemberAction, userId)

  // Closing the rename form returns focus to the button that opened it,
  // once that button is back in the DOM.
  const returnFocus = useRef(false)
  useEffect(() => {
    if (renaming || !returnFocus.current) return
    returnFocus.current = false
    renameButton.current?.focus()
  }, [renaming])

  function closeRename() {
    returnFocus.current = true
    setRenaming(false)
    setName(m.name)
    setNameError(undefined)
    rename.reset()
  }

  async function onRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const field = event.currentTarget.querySelector<HTMLElement>('input')
    if (!name.trim()) {
      setNameError('Enter a name.')
      field?.focus()
      return
    }
    setNameError(undefined)
    const outcome = await rename.submit({
      p_group_id: groupId,
      p_member_id: m.id,
      p_name: name.trim(),
    })
    if (outcome.status === 'saved') {
      router.refresh()
      closeRename()
    } else {
      field?.focus()
    }
  }

  const renameError =
    nameError ??
    (rename.rejection?.field ? rename.rejection.message : undefined)
  const removeReason = m.isYou
    ? 'You own this group, so you stay in it.'
    : m.balance === null
      ? 'Their balance can’t be checked right now.'
      : !m.settled
        ? `Balance ${m.balance}: settle up before removing them.`
        : null

  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Avatar name={m.name} color={m.color} size="size-8" />
        <span className="min-w-0 flex-1 font-semibold [overflow-wrap:anywhere]">
          {m.name}
          {m.isYou && <span className="font-normal"> (you)</span>}
        </span>
        {!m.removed && m.balance !== null && (
          <span className="text-sm text-text-secondary tabular-nums">
            {m.settled ? 'Settled' : m.balance}
          </span>
        )}
      </div>
      {renaming ? (
        <form
          noValidate
          onSubmit={onRename}
          onKeyDown={(e) => {
            if (e.key === 'Escape') closeRename()
          }}
          className="flex flex-col gap-2"
        >
          <label htmlFor={`${id}-name`} className="text-sm font-semibold">
            New name for {m.name}
          </label>
          <input
            id={`${id}-name`}
            value={name}
            maxLength={LIMITS.memberName}
            autoComplete="off"
            autoFocus
            onChange={(e) => setName(e.target.value)}
            className={input}
            {...invalid(`${id}-name`, renameError)}
          />
          <FieldError id={`${id}-name-error`} text={renameError} />
          <WriteStatus
            rejection={rename.rejection}
            unconfirmed={rename.unconfirmed}
          />
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={rename.pending} className={primary}>
              {rename.pending ? 'Saving…' : 'Save name'}
            </button>
            <button type="button" onClick={closeRename} className={secondary}>
              Cancel
            </button>
          </div>
        </form>
      ) : m.removed ? (
        <div className="flex flex-col gap-2">
          <WriteStatus
            rejection={restore.rejection}
            unconfirmed={restore.unconfirmed}
          />
          <button
            type="button"
            disabled={restore.pending}
            aria-label={`Restore ${m.name}`}
            onClick={async () => {
              const outcome = await restore.submit({
                p_group_id: groupId,
                p_member_id: m.id,
              })
              if (outcome.status === 'saved') router.refresh()
            }}
            className={`${secondary} self-start`}
          >
            {restore.pending ? 'Restoring…' : 'Restore'}
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <button
              ref={renameButton}
              type="button"
              aria-label={`Rename ${m.name}`}
              onClick={() => setRenaming(true)}
              className={secondary}
            >
              Rename
            </button>
            {removeReason === null && (
              <button
                type="button"
                disabled={remove.pending}
                aria-label={`Remove ${m.name}`}
                onClick={async () => {
                  const outcome = await remove.submit({
                    p_group_id: groupId,
                    p_member_id: m.id,
                  })
                  if (outcome.status === 'saved') router.refresh()
                }}
                className={secondary}
              >
                {remove.pending ? 'Removing…' : 'Remove'}
              </button>
            )}
          </div>
          {removeReason && (
            <p className="text-sm text-text-secondary">{removeReason}</p>
          )}
          <WriteStatus
            rejection={remove.rejection}
            unconfirmed={remove.unconfirmed}
          />
        </div>
      )}
    </li>
  )
}

function AddMember({
  userId,
  groupId,
  usedColors,
  removed,
}: {
  userId: string
  groupId: string
  usedColors: string[]
  removed: ManagedMember[]
}) {
  const id = useId()
  const fid = (f: string) => `${id}-${f}`
  const router = useRouter()
  const [name, setName] = useState('')
  const [color, setColor] = useState(() => nextSwatch(usedColors))
  const [nameError, setNameError] = useState<string>()
  const [status, setStatus] = useState('')
  const add = useWrite(addMemberAction, userId)
  const restore = useWrite(restoreMemberAction, userId)
  const nameField = useRef<HTMLInputElement>(null)

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setStatus('')
    if (!name.trim()) {
      setNameError('Enter a name.')
      nameField.current?.focus()
      return
    }
    setNameError(undefined)
    const outcome = await add.submit({
      p_group_id: groupId,
      p_name: name.trim(),
      p_avatar_color: color,
    })
    if (outcome.status === 'saved') {
      setStatus(
        outcome.result.restored
          ? `${name.trim()} was in the group before: restored, with their history.`
          : `${name.trim()} added.`,
      )
      setName('')
      setColor(nextSwatch([...usedColors, color]))
      router.refresh()
      nameField.current?.focus()
    } else if (outcome.status === 'rejected' && outcome.field) {
      nameField.current?.focus()
    }
  }

  const refused = add.rejection
  const restoreId =
    refused?.code === 'RESTORE_REQUIRES_ID' ? refused.memberId : undefined
  const restorable = removed.find((m) => m.id === restoreId)
  const error =
    nameError ?? (refused?.field === 'name' ? refused.message : undefined)
  const colorError = refused?.field === 'color' ? refused.message : undefined

  return (
    <form
      noValidate
      onSubmit={onSubmit}
      aria-labelledby={fid('title')}
      className="flex flex-col gap-4 border-t border-border-subtle pt-4"
    >
      <h3 id={fid('title')} className="font-semibold">
        Add a member
      </h3>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={fid('name')} className="text-sm font-semibold">
          Name
        </label>
        <input
          ref={nameField}
          id={fid('name')}
          name="name"
          value={name}
          maxLength={LIMITS.memberName}
          autoComplete="off"
          onChange={(e) => setName(e.target.value)}
          className={input}
          {...invalid(fid('name'), error)}
        />
        <FieldError id={`${fid('name')}-error`} text={error} />
        {restorable && (
          <button
            type="button"
            disabled={restore.pending}
            onClick={async () => {
              const outcome = await restore.submit({
                p_group_id: groupId,
                p_member_id: restorable.id,
              })
              if (outcome.status === 'saved') {
                add.reset()
                setStatus(`${restorable.name} restored, with their history.`)
                setName('')
                router.refresh()
                nameField.current?.focus()
              }
            }}
            className={`${secondary} self-start`}
          >
            Restore {restorable.name} instead
          </button>
        )}
        <WriteStatus
          rejection={restore.rejection}
          unconfirmed={restore.unconfirmed}
        />
      </div>
      <SwatchPicker
        name="color"
        value={color}
        onChange={setColor}
        error={colorError}
        errorId={`${fid('color')}-error`}
      />
      <FieldError id={`${fid('color')}-error`} text={colorError} />
      <WriteStatus rejection={refused} unconfirmed={add.unconfirmed} />
      <div role="status" className="text-sm empty:hidden">
        {status}
      </div>
      <button
        type="submit"
        disabled={add.pending}
        className={`${primary} self-start`}
      >
        {add.pending ? 'Adding…' : 'Add member'}
      </button>
    </form>
  )
}
