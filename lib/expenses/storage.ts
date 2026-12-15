/**
 * What the form keeps in localStorage, scoped to one user in one group:
 * - the last category they used (a default, nothing more), and
 * - unconfirmed saves: requests sent without a definite answer, one record
 *   per request id. Kept across reloads so the same request (same id, same
 *   payload) can be retried; a different user or group never sees them.
 *   Per request, not per group: two tabs saving at once each keep and clear
 *   only their own record.
 *
 * Everything read back is validated; anything malformed is dropped, never
 * trusted. A storage failure (private mode, quota) only loses the
 * convenience, never the save.
 */
import type { EntryCategory, SaveExpenseArgs } from './types'

const PREFIX = 'expense-splitter'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const key = (kind: string, userId: string, groupId: string) =>
  `${PREFIX}:${kind}:${userId}:${groupId}`

function read(k: string): unknown {
  try {
    const raw = globalThis.localStorage?.getItem(k)
    return raw ? (JSON.parse(raw) as unknown) : null
  } catch {
    return null
  }
}

function write(k: string, value: unknown | null): void {
  try {
    if (value === null) globalThis.localStorage?.removeItem(k)
    else globalThis.localStorage?.setItem(k, JSON.stringify(value))
  } catch {
    // Storage unavailable: the default/recovery is lost, the save isn't.
  }
}

/** The last category used here, if it still exists in the group. */
export function readLastCategory(
  userId: string,
  groupId: string,
  categories: readonly EntryCategory[],
): string | null {
  const stored = read(key('last-category', userId, groupId))
  return typeof stored === 'string' && categories.some((c) => c.id === stored)
    ? stored
    : null
}

export function writeLastCategory(
  userId: string,
  groupId: string,
  categoryId: string,
): void {
  write(key('last-category', userId, groupId), categoryId)
}

export interface UnconfirmedSave {
  /** Who sent it and where: checked again on read. */
  userId: string
  args: SaveExpenseArgs
  sentAt: string
}

const isString = (v: unknown): v is string => typeof v === 'string'

function isArgs(v: unknown, groupId: string): v is SaveExpenseArgs {
  if (!v || typeof v !== 'object') return false
  const a = v as Record<string, unknown>
  return (
    a.p_group_id === groupId &&
    isString(a.p_request_id) &&
    UUID.test(a.p_request_id) &&
    isString(a.p_amount_minor) &&
    /^[1-9]\d{0,14}$/.test(a.p_amount_minor) &&
    isString(a.p_currency) &&
    isString(a.p_payer_member_id) &&
    Array.isArray(a.p_participant_ids) &&
    a.p_participant_ids.every(isString) &&
    isString(a.p_occurred_on) &&
    isString(a.p_category_id) &&
    isString(a.p_description) &&
    (a.p_notes === null || isString(a.p_notes))
  )
}

const unconfirmedPrefix = (userId: string, groupId: string) =>
  `${key('unconfirmed', userId, groupId)}:`

function isUnconfirmed(
  v: unknown,
  userId: string,
  groupId: string,
  requestId: string,
): v is UnconfirmedSave {
  if (!v || typeof v !== 'object') return false
  const u = v as UnconfirmedSave
  return (
    u.userId === userId &&
    isString(u.sentAt) &&
    isArgs(u.args, groupId) &&
    u.args.p_request_id === requestId
  )
}

/**
 * The most recent unconfirmed save for this user and group, or null.
 * Malformed records are dropped. Others are left alone: another tab may
 * still be waiting on its own. Retrying someone else's record from this tab
 * is safe anyway (same id, same payload: the server replays or saves once).
 */
export function readUnconfirmed(
  userId: string,
  groupId: string,
): UnconfirmedSave | null {
  const prefix = unconfirmedPrefix(userId, groupId)
  let newest: UnconfirmedSave | null = null
  for (const k of storageKeys()) {
    if (!k.startsWith(prefix)) continue
    const stored = read(k)
    if (!isUnconfirmed(stored, userId, groupId, k.slice(prefix.length))) {
      write(k, null) // malformed or tampered: drop it
      continue
    }
    if (!newest || stored.sentAt > newest.sentAt) newest = stored
  }
  return newest
}

export function writeUnconfirmed(save: UnconfirmedSave): void {
  write(
    unconfirmedPrefix(save.userId, save.args.p_group_id) +
      save.args.p_request_id,
    save,
  )
}

/** Forget one request (its outcome is known, or the user gave it up). */
export function clearUnconfirmed(
  userId: string,
  groupId: string,
  requestId: string,
): void {
  write(unconfirmedPrefix(userId, groupId) + requestId, null)
}

function storageKeys(): string[] {
  try {
    const store = globalThis.localStorage
    if (!store) return []
    // Copied first: dropping a malformed record while iterating would
    // shift the indexes.
    return Array.from({ length: store.length }, (_, i) => store.key(i)).filter(
      (k): k is string => k !== null,
    )
  } catch {
    return []
  }
}
