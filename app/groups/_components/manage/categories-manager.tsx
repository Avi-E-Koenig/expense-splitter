'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import type { GroupCategory } from '@/lib/dashboard/categories'
import {
  CATEGORY_ICON_LABELS,
  CATEGORY_LIMIT,
  categoryNameError,
} from '@/lib/groups/categories'
import {
  createCategoryAction,
  deleteCategoryAction,
} from '../../manage-actions'
import { CategoryIcon, plural } from '../activity-list'
import {
  card,
  FieldError,
  input,
  primary,
  secondary,
  useWrite,
  WriteStatus,
} from './ui'

const danger =
  'min-h-11 rounded-md bg-error px-5 font-semibold text-white disabled:opacity-60 dark:text-bg-primary'

const expenses = (n: number) => (n === 0 ? 'No expenses' : plural(n, 'expense'))

/** What the delete confirm was opened on, as of one revision. */
interface Confirming {
  id: string
  name: string
  count: number
  revision: string
}

/**
 * A group's categories (#14). Any member manages them, guests included
 * (the RPCs check membership, not ownership): add one with a name and an
 * icon, or delete one the group added, after a confirm that says how many
 * expenses move to Other.
 *
 * `counts` comes from the full snapshot read at `ledgerRevision`, and the
 * delete names that revision, so the count confirmed is the count moved
 * (STALE_REVISION otherwise: a new confirm against the refreshed page).
 */
export function CategoriesManager({
  userId,
  groupId,
  ledgerRevision,
  categories,
  counts,
}: {
  userId: string
  groupId: string
  ledgerRevision: string
  categories: GroupCategory[]
  /** Expenses per category id, at ledgerRevision. */
  counts: Record<string, number>
}) {
  const id = useId()
  const router = useRouter()
  const dialog = useRef<HTMLDialogElement>(null)
  const notice = useRef<HTMLParagraphElement>(null)
  const remove = useWrite(deleteCategoryAction, userId)
  const [confirming, setConfirming] = useState<Confirming | null>(null)
  // What the notice says, and whether it takes focus (the button used is
  // gone, or the confirm closed under the member).
  const [said, setSaid] = useState<{ text: string; focus: boolean }>({
    text: '',
    focus: false,
  })

  const own = categories.filter((c) => c.own)
  const builtIn = categories.filter((c) => !c.own)

  // The group changed while the confirm was open: its count may be stale,
  // so drop it (adjusting state while rendering, as DeleteGroup does).
  // Not while its delete is in flight: the answer belongs to this
  // confirm, and the RPC's revision check (STALE_REVISION) already guards
  // the count. Once answered, this runs again if still needed.
  if (
    confirming !== null &&
    confirming.revision !== ledgerRevision &&
    !remove.pending
  ) {
    setConfirming(null)
    setSaid({ text: CHANGED, focus: true })
  }

  // The native dialog follows: closed whenever no confirm is open.
  useEffect(() => {
    const d = dialog.current
    if (confirming === null && d?.open) d.close()
    if (confirming === null && said.focus) notice.current?.focus()
  }, [confirming, said])

  function open(c: GroupCategory) {
    // One confirm at a time, and none while a delete awaits its answer.
    if (remove.pending || confirming !== null) return
    remove.reset()
    setSaid({ text: '', focus: false })
    setConfirming({
      id: c.id,
      name: c.name,
      count: counts[c.id] ?? 0,
      revision: ledgerRevision,
    })
    dialog.current?.showModal()
  }

  async function confirm() {
    if (confirming === null) return
    const outcome = await remove.submit({
      p_group_id: groupId,
      p_category_id: confirming.id,
      p_expected_revision: confirming.revision,
    })
    if (outcome.status === 'saved') {
      const moved = Number(outcome.result.moved_count ?? 0)
      setConfirming(null)
      setSaid({
        text: `Deleted “${confirming.name}”. ${
          moved === 0
            ? 'No expenses moved.'
            : `${plural(moved, 'expense')} moved to Other.`
        }`,
        focus: true,
      })
      router.refresh()
    } else if (
      outcome.status === 'rejected' &&
      (outcome.code === 'STALE_REVISION' ||
        outcome.code === 'CATEGORY_NOT_FOUND')
    ) {
      // Close now; the refreshed page shows what changed.
      setConfirming(null)
      setSaid({ text: CHANGED, focus: true })
      router.refresh()
    }
  }

  return (
    <section aria-labelledby={`${id}-title`} className={card}>
      <h2 id={`${id}-title`} className="text-xl font-semibold">
        Categories
      </h2>
      <p className="text-sm text-text-secondary">
        Anyone in the group can add categories and delete the ones it added. A
        deleted category’s expenses move to Other.
      </p>
      {/* Always rendered and exposed: a live region that appears with its
          first message, or is display:none until then, may not announce it
          (role=status alone was silent in Orca). Empty, it is only
          visually hidden. */}
      <p
        ref={notice}
        tabIndex={-1}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="text-sm empty:sr-only"
      >
        {said.text}
      </p>

      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h3 className="font-semibold">Added by this group</h3>
        <p className="text-sm text-text-secondary tabular-nums">
          {own.length} of {CATEGORY_LIMIT} added
        </p>
      </div>
      {own.length > 0 ? (
        <ul
          aria-label="Categories added by this group"
          className="divide-y divide-border-subtle"
        >
          {own.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-3 py-2">
              <CategoryIcon name={c.icon} />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <span className="font-semibold">{c.name}</span>
                <span className="block text-sm text-text-secondary">
                  {expenses(counts[c.id] ?? 0)}
                </span>
              </span>
              <button
                type="button"
                aria-label={`Delete ${c.name}`}
                onClick={() => open(c)}
                className={`${secondary} border-error text-error`}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-text-secondary">
          This group hasn’t added any yet.
        </p>
      )}

      <AddCategory
        userId={userId}
        groupId={groupId}
        ownCount={own.length}
        ledgerRevision={ledgerRevision}
        onAdded={(name) => setSaid({ text: `Added “${name}”.`, focus: false })}
        onEdit={() => setSaid((s) => (s.text ? { text: '', focus: false } : s))}
      />

      <h3 className="font-semibold">Built in</h3>
      <ul
        aria-label="Built-in categories"
        className="flex flex-wrap gap-x-4 gap-y-2 text-sm"
      >
        {builtIn.map((c) => (
          <li key={c.id} className="inline-flex items-center gap-1.5">
            <CategoryIcon name={c.icon} />
            {c.name}
          </li>
        ))}
      </ul>

      <dialog
        ref={dialog}
        aria-labelledby={`${id}-dialog-title`}
        aria-describedby={`${id}-dialog-body`}
        onClose={() => setConfirming(null)}
        // Escape fires "cancel". While a delete is in flight its answer
        // belongs to this confirm: closing now would let it land on the
        // next one (another category's), so it stays until answered.
        onCancel={(e) => {
          if (remove.pending) e.preventDefault()
        }}
        className="m-auto max-w-md rounded-xl border border-border bg-surface p-6 text-text-primary backdrop:bg-black/50"
      >
        <h2
          id={`${id}-dialog-title`}
          className="text-lg font-semibold [overflow-wrap:anywhere]"
        >
          Delete “{confirming?.name}”?
        </h2>
        <p id={`${id}-dialog-body`} className="mt-2">
          {confirming && confirming.count > 0
            ? `Its ${plural(confirming.count, 'expense')} will move to Other.`
            : 'No expenses use it.'}{' '}
          This can’t be undone.
        </p>
        <div className="mt-4">
          <WriteStatus
            rejection={remove.rejection}
            unconfirmed={remove.unconfirmed}
          />
        </div>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {/* Cancel first and focused: the safe choice is the default. */}
          <button
            type="button"
            autoFocus
            disabled={remove.pending}
            onClick={() => setConfirming(null)}
            className={secondary}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={remove.pending || confirming === null}
            onClick={confirm}
            className={danger}
          >
            {remove.pending ? 'Deleting…' : 'Delete category'}
          </button>
        </div>
      </dialog>
    </section>
  )
}

const CHANGED =
  'The group changed since you opened the confirmation. Check the latest, then delete again if it’s still what you want.'

function AddCategory({
  userId,
  groupId,
  ownCount,
  ledgerRevision,
  onAdded,
  onEdit,
}: {
  userId: string
  groupId: string
  /** How many categories of its own the group has, as this page read it. */
  ownCount: number
  /** The revision ownCount was read at. */
  ledgerRevision: string
  onAdded: (name: string) => void
  onEdit: () => void
}) {
  const id = useId()
  const router = useRouter()
  const nameField = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [icon, setIcon] = useState('ellipsis')
  const [nameError, setNameError] = useState<string>()
  const create = useWrite(createCategoryAction, userId)
  // CATEGORY_LIMIT came back while the page still showed room: the
  // revision it was refused at. Adding stays off until a refresh brings a
  // newer one; then `full` decides, and the old refusal goes. Every
  // category write bumps the revision, so 49 → 50 → 49 is three of them.
  const [refusedAt, setRefusedAt] = useState<string | null>(null)
  if (refusedAt !== null && refusedAt !== ledgerRevision) {
    // Adjusting state while rendering (React's "reset on prop change").
    setRefusedAt(null)
    if (create.rejection?.code === 'CATEGORY_LIMIT') create.reset()
  }
  const full = ownCount >= CATEGORY_LIMIT
  const blocked = full || refusedAt === ledgerRevision
  // After a send, focus goes to the name (saved: ready for the next one;
  // refused on the name) or to the chosen icon (refused on the icon). Both
  // are disabled while the send is pending: focus once that's over.
  const iconGroup = useRef<HTMLFieldSetElement>(null)
  // Set before the send, read once it's over: the rejection is state from
  // the same update as `pending`, so the target can't race the await.
  const refocus = useRef(false)
  useEffect(() => {
    if (create.pending || !refocus.current) return
    refocus.current = false
    if (create.rejection?.field === 'icon') {
      iconGroup.current
        ?.querySelector<HTMLInputElement>('input:checked')
        ?.focus()
    } else {
      nameField.current?.focus()
    }
  }, [create.pending, create.rejection])

  const fieldError = (field: 'name' | 'icon') =>
    create.rejection?.field === field ? create.rejection.message : undefined
  const shownNameError = nameError ?? fieldError('name')
  const iconError = fieldError('icon')

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const problem = categoryNameError(name)
    if (problem) {
      create.reset()
      setNameError(problem)
      nameField.current?.focus()
      return
    }
    setNameError(undefined)
    const trimmed = name.trim()
    refocus.current = true
    const outcome = await create.submit({
      p_group_id: groupId,
      p_name: trimmed,
      p_icon: icon,
    })
    if (outcome.status === 'saved') {
      setName('')
      onAdded(trimmed)
      router.refresh()
    } else if (
      outcome.status === 'rejected' &&
      outcome.code === 'CATEGORY_LIMIT'
    ) {
      setRefusedAt(ledgerRevision)
      router.refresh()
    }
  }

  return (
    <form
      noValidate
      onSubmit={onSubmit}
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3 rounded-lg border border-border-subtle p-3"
    >
      <h3 id={`${id}-title`} className="font-semibold">
        Add a category
      </h3>
      {full && (
        <p className="text-sm">
          This group has {CATEGORY_LIMIT} categories of its own, the most
          allowed. Delete one to add another.
        </p>
      )}
      <fieldset disabled={blocked || create.pending} className="contents">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-name`} className="text-sm font-semibold">
            Name
          </label>
          <input
            ref={nameField}
            id={`${id}-name`}
            value={name}
            autoComplete="off"
            onChange={(e) => {
              setName(e.target.value)
              onEdit()
            }}
            aria-invalid={shownNameError ? true : undefined}
            aria-describedby={`${id}-name-hint${
              shownNameError ? ` ${id}-name-error` : ''
            }`}
            className={input}
          />
          <p id={`${id}-name-hint`} className="text-sm text-text-secondary">
            Up to 40 characters.
          </p>
          <FieldError id={`${id}-name-error`} text={shownNameError} />
        </div>
        <fieldset
          ref={iconGroup}
          aria-describedby={iconError ? `${id}-icon-error` : undefined}
          aria-invalid={iconError ? true : undefined}
        >
          <legend className="text-sm font-semibold">Icon</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {CATEGORY_ICON_LABELS.map((i) => (
              <label
                key={i.name}
                className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md border border-border px-3 text-sm has-checked:border-accent has-checked:bg-bg-secondary has-checked:font-semibold has-focus-visible:outline-2 has-focus-visible:outline-focus"
              >
                <input
                  type="radio"
                  name={`${id}-icon`}
                  value={i.name}
                  checked={icon === i.name}
                  onChange={() => setIcon(i.name)}
                  // Focus lands on a radio, so the error is said there too.
                  aria-describedby={iconError ? `${id}-icon-error` : undefined}
                  className="sr-only"
                />
                <CategoryIcon name={i.name} />
                {i.label}
              </label>
            ))}
          </div>
          <FieldError id={`${id}-icon-error`} text={iconError} />
        </fieldset>
      </fieldset>
      <WriteStatus
        rejection={create.rejection}
        unconfirmed={create.unconfirmed}
      />
      <button
        type="submit"
        disabled={blocked || create.pending}
        className={`${primary} self-start`}
      >
        {create.pending ? 'Adding…' : 'Add category'}
      </button>
    </form>
  )
}
