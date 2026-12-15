/**
 * The at-most-once machinery every ledger write form shares (expenses,
 * settlements): which request to send, whether an answer settles it, and
 * where an unconfirmed request waits for its retry.
 *
 * - A fresh draft gets a fresh request id.
 * - An unconfirmed write (sent, no definite answer) is retried with the
 *   SAME id and the SAME payload: the server then either replays the
 *   stored result (it committed) or writes it now (it didn't). Never twice.
 * - If the draft changed since that unconfirmed send, sending it under a
 *   new id could write a second row when the first one did commit. So the
 *   form asks first (confirm-new), and only an explicit "save as new" gets
 *   a new id.
 * - A definite answer settles it: saved, or a refusal of a first send (it
 *   wrote nothing). A refusal of a RETRY only settles it when the server
 *   refused after its replay check; otherwise the first send may still
 *   have committed.
 *
 * See docs/ledger-writes.md for the server side of the contract.
 */

/** Every write RPC's arguments carry the client's request id. */
export interface LedgerArgs {
  p_group_id: string
  p_request_id: string
}

export type SendPlan<A extends LedgerArgs> =
  | { kind: 'send'; args: A; retry: boolean }
  | { kind: 'confirm-new'; unconfirmed: A }

/**
 * `build(id)` turns the current draft into a request with that id;
 * `fingerprint` is the request without its id, in a canonical form.
 */
export function planSend<A extends LedgerArgs>(
  build: (requestId: string) => A,
  unconfirmed: A | null,
  newId: () => string,
  fingerprint: (args: A) => string,
): SendPlan<A> {
  if (!unconfirmed) return { kind: 'send', args: build(newId()), retry: false }
  const again = build(unconfirmed.p_request_id)
  if (fingerprint(again) === fingerprint(unconfirmed)) {
    return { kind: 'send', args: unconfirmed, retry: true }
  }
  return { kind: 'confirm-new', unconfirmed }
}

/** After the user confirmed: the changed draft as a new request. */
export function planNew<A extends LedgerArgs>(
  build: (requestId: string) => A,
  newId: () => string,
): SendPlan<A> {
  return { kind: 'send', args: build(newId()), retry: false }
}

/** The part of any write's outcome that decides whether it is settled. */
export type Outcome =
  | { status: 'saved' }
  | { status: 'unknown' }
  | { status: 'rejected'; code: string; stale?: boolean }

/**
 * Whether this answer ends the request (forget it) or leaves it
 * unconfirmed (keep it, retry it unchanged). `retry`: the same request was
 * sent before without an answer. `afterReplay`: whether a refusal comes
 * after the RPC's replay lookup (so it proves the first send didn't
 * commit).
 */
export function settles(
  outcome: Outcome,
  retry: boolean,
  afterReplay: (refusal: Extract<Outcome, { status: 'rejected' }>) => boolean,
): boolean {
  if (outcome.status === 'saved') return true
  if (outcome.status === 'unknown') return false
  if (!retry) return true
  return afterReplay(outcome)
}

// ---------------------------------------------------------------------------
// localStorage

export const PREFIX = 'expense-splitter'
export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** `expense-splitter:<kind>:<user>:<group>` */
export const storageKey = (kind: string, userId: string, groupId: string) =>
  `${PREFIX}:${kind}:${userId}:${groupId}`

export function readStored(k: string): unknown {
  try {
    const raw = globalThis.localStorage?.getItem(k)
    return raw ? (JSON.parse(raw) as unknown) : null
  } catch {
    return null
  }
}

export function writeStored(k: string, value: unknown | null): void {
  try {
    if (value === null) globalThis.localStorage?.removeItem(k)
    else globalThis.localStorage?.setItem(k, JSON.stringify(value))
  } catch {
    // Storage unavailable: the recovery is lost, the write isn't.
  }
}

export interface Unconfirmed<A extends LedgerArgs> {
  /** Who sent it and where: checked again on read. */
  userId: string
  args: A
  sentAt: string
}

export interface UnconfirmedStore<A extends LedgerArgs> {
  /** The most recent unconfirmed request for this user and group. */
  read: (userId: string, groupId: string) => Unconfirmed<A> | null
  write: (save: Unconfirmed<A>) => void
  /** Forget one request (its outcome is known, or the user gave it up). */
  clear: (userId: string, groupId: string, requestId: string) => void
}

/**
 * Unconfirmed requests of one kind, scoped to one user in one group: one
 * record per request id, kept across reloads so the same request (same id,
 * same payload) can be retried; a different user or group never sees
 * them. Per request, not per group: two tabs each keep and clear only
 * their own record.
 *
 * `kind` names the key space (one per form, so an expense and a settlement
 * never read each other's records); `isArgs` validates what is read back.
 * Anything malformed is dropped, never trusted. Others are left alone:
 * another tab may still be waiting on its own, and retrying it from here
 * is safe anyway (same id, same payload).
 */
export function unconfirmedStore<A extends LedgerArgs>(
  kind: string,
  isArgs: (v: unknown, groupId: string) => v is A,
): UnconfirmedStore<A> {
  const prefix = (userId: string, groupId: string) =>
    `${storageKey(kind, userId, groupId)}:`

  const isUnconfirmed = (
    v: unknown,
    userId: string,
    groupId: string,
    requestId: string,
  ): v is Unconfirmed<A> => {
    if (!v || typeof v !== 'object') return false
    const u = v as Unconfirmed<A>
    return (
      u.userId === userId &&
      typeof u.sentAt === 'string' &&
      isArgs(u.args, groupId) &&
      u.args.p_request_id === requestId
    )
  }

  return {
    read(userId, groupId) {
      const p = prefix(userId, groupId)
      let newest: Unconfirmed<A> | null = null
      for (const k of storageKeys()) {
        if (!k.startsWith(p)) continue
        const stored = readStored(k)
        if (!isUnconfirmed(stored, userId, groupId, k.slice(p.length))) {
          writeStored(k, null) // malformed or tampered: drop it
          continue
        }
        if (!newest || stored.sentAt > newest.sentAt) newest = stored
      }
      return newest
    },
    write(save) {
      writeStored(
        prefix(save.userId, save.args.p_group_id) + save.args.p_request_id,
        save,
      )
    },
    clear(userId, groupId, requestId) {
      writeStored(prefix(userId, groupId) + requestId, null)
    },
  }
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
