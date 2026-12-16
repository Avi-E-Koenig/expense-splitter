'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { DELETED_ACCOUNT_MARK, memberName } from '@/lib/dashboard/present'
import { LIMITS, nextSwatch } from '@/lib/groups/manage'
import {
  MEMBER_EMAIL_MAX,
  normalizeMemberEmail,
} from '@/lib/groups/member-email'
import {
  addMemberAction,
  removeMemberAction,
  renameMemberAction,
  restoreMemberAction,
  setMemberEmailAction,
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
  /** The member belongs to an account (#19: then it takes no email). */
  linked: boolean
  /** Their account was deleted (#28): no email either. */
  accountDeleted: boolean
  /** An email waits for its account (#19); the address is never shown. */
  invitePending: boolean
}

/** What the email field asks for, client side and from the RPC alike. */
const EMAIL_INVALID = 'Enter an email address like name@example.com.'

/**
 * The owner's member list (#16): add by name, rename, remove at a zero
 * balance (soft: their name stays in history), restore a removed one.
 * Adding a removed member's name restores them (the RPC does it); for a
 * removed member with an account it offers the restore by id instead.
 *
 * #19: an owner with an account can give a member without one an email.
 * When someone signs in with it, verified, the member becomes theirs
 * (docs/members-email.md). The address is never shown back (D3): the row
 * says "Invite pending", with Change email and Cancel invite. Guests get
 * a sign-up link instead (the RPCs refuse their emails).
 */
export function MembersManager({
  userId,
  groupId,
  members,
  guest,
}: {
  userId: string
  groupId: string
  members: ManagedMember[]
  /** The owner is a guest: no emails (ANONYMOUS_USER). */
  guest: boolean
}) {
  const id = useId()
  const active = members.filter((m) => !m.removed)
  const removed = members.filter((m) => m.removed)
  // A removed or restored member's row moves to the other list (and its
  // button with it): focus follows them there, and the change is said.
  const [moved, setMoved] = useState<{ id: string; removed: boolean } | null>(
    null,
  )
  const [announcement, setAnnouncement] = useState('')
  // The add form's own outcome. Lifted here so a later row change can
  // supersede it: two live messages about the same member (Invite pending
  // vs cancelled) must never stand side by side.
  const [addStatus, setAddStatus] = useState('')
  const announce = (text: string) => {
    setAnnouncement(text)
    setAddStatus('')
  }
  const onMoved = (member: ManagedMember, nowRemoved: boolean) => {
    setMoved({ id: member.id, removed: nowRemoved })
    announce(
      nowRemoved
        ? `${memberName(member)} removed. Their name stays on past expenses and payments.`
        : `${memberName(member)} restored, with their history.`,
    )
  }
  const row = (m: ManagedMember) => (
    <MemberRow
      key={m.id}
      userId={userId}
      groupId={groupId}
      member={m}
      guest={guest}
      onMoved={onMoved}
      announce={announce}
      focusOnMount={moved?.id === m.id && moved.removed === m.removed}
      onFocused={() => setMoved(null)}
    />
  )
  return (
    <section aria-labelledby={`${id}-title`} className={card}>
      <h2 id={`${id}-title`} className="text-xl font-semibold">
        Members
      </h2>
      {/* Mounted and exposed while empty, so its first message is said. */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="text-sm empty:sr-only"
      >
        {announcement}
      </div>
      <ul
        aria-label="Members in the group"
        className="divide-y divide-border-subtle"
      >
        {active.map(row)}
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
            {removed.map(row)}
          </ul>
        </>
      )}
      <AddMember
        userId={userId}
        groupId={groupId}
        usedColors={active.map((m) => m.color)}
        removed={removed}
        guest={guest}
        status={addStatus}
        setStatus={setAddStatus}
        onChange={() => setAnnouncement('')}
      />
    </section>
  )
}

function MemberRow({
  userId,
  groupId,
  member: m,
  guest,
  onMoved,
  announce,
  focusOnMount,
  onFocused,
}: {
  userId: string
  groupId: string
  member: ManagedMember
  guest: boolean
  /** Removed or restored: the row is about to move to the other list. */
  onMoved: (member: ManagedMember, nowRemoved: boolean) => void
  /** Says an outcome in the list's live region. */
  announce: (text: string) => void
  /** This row is where a removed or restored member just landed. */
  focusOnMount: boolean
  onFocused: () => void
}) {
  const id = useId()
  const router = useRouter()
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(m.name)
  const [nameError, setNameError] = useState<string>()
  const renameButton = useRef<HTMLButtonElement>(null)
  const restoreButton = useRef<HTMLButtonElement>(null)

  // The member moved here (removed, or restored): their row's own button
  // takes focus, as the one used went with the old row.
  useEffect(() => {
    if (!focusOnMount) return
    ;(m.removed ? restoreButton : renameButton).current?.focus()
    onFocused()
  }, [focusOnMount, m.removed, onFocused])
  const rename = useWrite(renameMemberAction, userId)
  const remove = useWrite(removeMemberAction, userId)
  const restore = useWrite(restoreMemberAction, userId)
  const setEmail = useWrite(setMemberEmailAction, userId)
  const cancelInvite = useWrite(setMemberEmailAction, userId)
  const [emailing, setEmailing] = useState(false)
  const [email, setEmailText] = useState('')
  const [emailError, setEmailError] = useState<string>()
  const emailButton = useRef<HTMLButtonElement>(null)
  const emailField = useRef<HTMLInputElement>(null)
  // Only a member without an account, active and not deleted, can take
  // an email (set_member_email's own checks, docs/members-email.md).
  const canEmail = !m.removed && !m.linked && !m.accountDeleted
  // One write per row at a time: a rename, email form or remove started
  // during another would unmount its alert and focus target, or race the
  // same member.
  const rowBusy = remove.pending || cancelInvite.pending || rename.pending

  // Closing the rename form returns focus to the button that opened it,
  // once that button is back in the DOM.
  const returnFocus = useRef(false)
  useEffect(() => {
    if (renaming || !returnFocus.current) return
    returnFocus.current = false
    renameButton.current?.focus()
  }, [renaming])

  function finishRename() {
    returnFocus.current = true
    setRenaming(false)
  }

  /** Escape or Cancel: not while a rename is out (its answer owns the form). */
  function closeRename() {
    if (rename.pending) return
    finishRename()
  }

  // The same for the email form, back to Add email / Change email (one
  // button, so focus survives its label changing after the refresh).
  const returnEmailFocus = useRef(false)
  useEffect(() => {
    if (emailing || !returnEmailFocus.current) return
    returnEmailFocus.current = false
    emailButton.current?.focus()
  }, [emailing])

  const refocusEmail = useRef(false)
  useEffect(() => {
    if (cancelInvite.pending || !refocusEmail.current) return
    refocusEmail.current = false
    emailButton.current?.focus()
  }, [cancelInvite.pending])

  function closeEmail() {
    // A save in flight owns the form: its answer is for what was sent.
    if (setEmail.pending) return
    returnEmailFocus.current = true
    setEmailing(false)
  }

  async function onSaveEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (setEmail.pending) return
    const normalized = normalizeMemberEmail(email)
    if (normalized === null) {
      setEmailError(EMAIL_INVALID)
      emailField.current?.focus()
      return
    }
    setEmailError(undefined)
    const outcome = await setEmail.submit({
      p_group_id: groupId,
      p_member_id: m.id,
      p_email: normalized,
    })
    if (outcome.status === 'saved') {
      announce(
        `Invite pending for ${m.name}: they join when they sign in with that email.`,
      )
      router.refresh()
      returnEmailFocus.current = true
      setEmailing(false)
    } else if (outcome.status === 'rejected' && outcome.field === 'email') {
      emailField.current?.focus()
    }
  }

  async function onRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (rename.pending) return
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
      finishRename()
    } else {
      field?.focus()
    }
  }

  const renameError =
    nameError ??
    (rename.rejection?.field ? rename.rejection.message : undefined)
  const emailFieldError =
    emailError ??
    (setEmail.rejection?.field === 'email'
      ? setEmail.rejection.message
      : undefined)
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
          {m.accountDeleted && (
            <span className="font-normal"> {DELETED_ACCOUNT_MARK}</span>
          )}
        </span>
        {!m.removed && m.balance !== null && (
          <span className="text-sm text-text-secondary tabular-nums">
            {m.settled ? 'Settled' : m.balance}
          </span>
        )}
      </div>
      {canEmail && m.invitePending && (
        <p className="text-sm text-text-secondary">Invite pending</p>
      )}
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
            New name for {memberName(m)}
          </label>
          <input
            id={`${id}-name`}
            value={name}
            maxLength={LIMITS.memberName}
            autoComplete="off"
            autoFocus
            readOnly={rename.pending}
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
            <button
              type="button"
              onClick={closeRename}
              disabled={rename.pending}
              className={secondary}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : emailing ? (
        <form
          method="post"
          noValidate
          onSubmit={onSaveEmail}
          onKeyDown={(e) => {
            if (e.key === 'Escape') closeEmail()
          }}
          className="flex flex-col gap-2"
        >
          <label htmlFor={`${id}-email`} className="text-sm font-semibold">
            Email for {m.name}
          </label>
          <p id={`${id}-email-hint`} className="text-sm text-text-secondary">
            {m.name} joins the group when they sign in with this email. No email
            is sent.
          </p>
          <input
            ref={emailField}
            id={`${id}-email`}
            type="email"
            value={email}
            maxLength={MEMBER_EMAIL_MAX}
            autoComplete="off"
            spellCheck={false}
            autoFocus
            readOnly={setEmail.pending}
            onChange={(e) => {
              setEmailText(e.target.value)
              setEmailError(undefined)
              setEmail.reset()
            }}
            className={input}
            aria-invalid={emailFieldError ? true : undefined}
            aria-describedby={
              emailFieldError
                ? `${id}-email-error ${id}-email-hint`
                : `${id}-email-hint`
            }
          />
          <FieldError id={`${id}-email-error`} text={emailFieldError} />
          <WriteStatus
            rejection={setEmail.rejection}
            unconfirmed={setEmail.unconfirmed}
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={setEmail.pending}
              className={primary}
            >
              {setEmail.pending ? 'Saving…' : 'Save email'}
            </button>
            <button
              type="button"
              onClick={closeEmail}
              disabled={setEmail.pending}
              className={secondary}
            >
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
            ref={restoreButton}
            type="button"
            disabled={restore.pending}
            aria-label={`Restore ${memberName(m)}`}
            onClick={async () => {
              const outcome = await restore.submit({
                p_group_id: groupId,
                p_member_id: m.id,
              })
              if (outcome.status === 'saved') {
                onMoved(m, false)
                router.refresh()
              }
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
              disabled={rowBusy}
              aria-label={`Rename ${memberName(m)}`}
              onClick={() => {
                // From the current name: a rename since may have changed it.
                setName(m.name)
                setNameError(undefined)
                rename.reset()
                setRenaming(true)
              }}
              className={secondary}
            >
              Rename
            </button>
            {canEmail && !guest && (
              <button
                ref={emailButton}
                type="button"
                disabled={rowBusy}
                aria-label={`${m.invitePending ? 'Change' : 'Add'} email for ${m.name}`}
                onClick={() => {
                  // Never prefilled: the address isn't readable (D3).
                  setEmailText('')
                  setEmailError(undefined)
                  setEmail.reset()
                  cancelInvite.reset()
                  setEmailing(true)
                }}
                className={secondary}
              >
                {m.invitePending ? 'Change email' : 'Add email'}
              </button>
            )}
            {canEmail && !guest && m.invitePending && (
              <button
                type="button"
                disabled={rowBusy}
                aria-label={`Cancel invite for ${m.name}`}
                onClick={async () => {
                  const outcome = await cancelInvite.submit({
                    p_group_id: groupId,
                    p_member_id: m.id,
                    p_email: null,
                  })
                  if (outcome.status === 'saved') {
                    announce(`Invite for ${m.name} cancelled.`)
                    router.refresh()
                    // This button goes with the invite: focus moves to
                    // the one that stays (Add email, after the refresh),
                    // once it's enabled again.
                    refocusEmail.current = true
                  }
                }}
                className={secondary}
              >
                {cancelInvite.pending ? 'Cancelling…' : 'Cancel invite'}
              </button>
            )}
            {removeReason === null && (
              <button
                type="button"
                disabled={rowBusy}
                aria-label={`Remove ${memberName(m)}`}
                onClick={async () => {
                  const outcome = await remove.submit({
                    p_group_id: groupId,
                    p_member_id: m.id,
                  })
                  if (outcome.status === 'saved') {
                    onMoved(m, true)
                    router.refresh()
                  }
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
          <WriteStatus
            rejection={cancelInvite.rejection}
            unconfirmed={cancelInvite.unconfirmed}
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
  guest,
  status,
  setStatus,
  onChange,
}: {
  userId: string
  groupId: string
  usedColors: string[]
  removed: ManagedMember[]
  guest: boolean
  /** This form's last outcome, kept by the list so a row change clears it. */
  status: string
  setStatus: (text: string) => void
  /** Something here changed: an earlier announcement is out of date. */
  onChange: () => void
}) {
  const id = useId()
  const fid = (f: string) => `${id}-${f}`
  const router = useRouter()
  const [name, setName] = useState('')
  const [color, setColor] = useState(() => nextSwatch(usedColors))
  const [nameError, setNameError] = useState<string>()
  const [email, setEmail] = useState('')
  const [emailError, setEmailError] = useState<string>()
  const add = useWrite(addMemberAction, userId)
  const restore = useWrite(restoreMemberAction, userId)
  const nameField = useRef<HTMLInputElement>(null)
  const emailField = useRef<HTMLInputElement>(null)
  // While a write is out, the form is frozen: its answer must apply to
  // what was sent, not to what was typed since.
  const busy = add.pending || restore.pending

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setStatus('')
    onChange()
    // Optional (#19): blank adds by name only.
    const normalized =
      guest || !email.trim() ? null : normalizeMemberEmail(email)
    const badEmail = normalized === null && !guest && email.trim() !== ''
    const badName = !name.trim()
    setNameError(badName ? 'Enter a name.' : undefined)
    setEmailError(badEmail ? EMAIL_INVALID : undefined)
    if (badName || badEmail) {
      ;(badName ? nameField : emailField).current?.focus()
      return
    }
    const outcome = await add.submit({
      p_group_id: groupId,
      p_name: name.trim(),
      p_avatar_color: color,
      p_email: normalized,
    })
    if (outcome.status === 'saved') {
      // A restore names the member it brought back, marked if their
      // account was deleted (#28); the typed name may differ in case.
      const back = removed.find((m) => m.id === outcome.result.member_id)
      const added = outcome.result.restored
        ? `${back ? memberName(back) : name.trim()} was in the group before: restored, with their history.`
        : `${name.trim()} added.`
      setStatus(
        normalized
          ? `${added} Invite pending: they join when they sign in with that email.`
          : added,
      )
      setName('')
      setEmail('')
      setColor(nextSwatch([...usedColors, color]))
      router.refresh()
      nameField.current?.focus()
    } else if (outcome.status === 'rejected' && outcome.field) {
      ;(outcome.field === 'email' ? emailField : nameField).current?.focus()
    }
  }

  const refused = add.rejection
  const restoreId =
    refused?.code === 'RESTORE_REQUIRES_ID' ? refused.memberId : undefined
  const restorable = removed.find((m) => m.id === restoreId)
  const error =
    nameError ?? (refused?.field === 'name' ? refused.message : undefined)
  const colorError = refused?.field === 'color' ? refused.message : undefined
  const emailFieldError =
    emailError ?? (refused?.field === 'email' ? refused.message : undefined)

  return (
    // method="post": before hydration (or without JS) a native submit
    // must never put what was typed, an email above all, in the URL.
    // The email field has no name either, so it's never in a native body.
    <form
      method="post"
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
          readOnly={busy}
          onChange={(e) => {
            setName(e.target.value)
            // A refusal (and its restore offer) was for the name sent.
            setNameError(undefined)
            add.reset()
            restore.reset()
          }}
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
                setStatus(
                  `${memberName(restorable)} restored, with their history.`,
                )
                setName('')
                // They have an account, so they take no email.
                setEmail('')
                router.refresh()
                nameField.current?.focus()
              }
            }}
            className={`${secondary} self-start`}
          >
            Restore {memberName(restorable)} instead
          </button>
        )}
        <WriteStatus
          rejection={restore.rejection}
          unconfirmed={restore.unconfirmed}
        />
      </div>
      {guest ? (
        <p className="text-sm">
          <Link
            href="/sign-up"
            className="font-semibold text-accent underline underline-offset-2"
          >
            Sign up to add members by email
          </Link>
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={fid('email')} className="text-sm font-semibold">
            Email (optional)
          </label>
          <p id={fid('email-hint')} className="text-sm text-text-secondary">
            They join the group when they sign in with this email. No email is
            sent.
          </p>
          <input
            ref={emailField}
            id={fid('email')}
            type="email"
            value={email}
            maxLength={MEMBER_EMAIL_MAX}
            autoComplete="off"
            spellCheck={false}
            readOnly={busy}
            onChange={(e) => {
              setEmail(e.target.value)
              setEmailError(undefined)
              add.reset()
              restore.reset()
            }}
            className={input}
            aria-invalid={emailFieldError ? true : undefined}
            aria-describedby={
              emailFieldError
                ? `${fid('email')}-error ${fid('email-hint')}`
                : fid('email-hint')
            }
          />
          <FieldError id={`${fid('email')}-error`} text={emailFieldError} />
        </div>
      )}
      <SwatchPicker
        name="color"
        value={color}
        onChange={setColor}
        disabled={busy}
        error={colorError}
        errorId={`${fid('color')}-error`}
      />
      <FieldError id={`${fid('color')}-error`} text={colorError} />
      <WriteStatus rejection={refused} unconfirmed={add.unconfirmed} />
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="text-sm empty:sr-only"
      >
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
