// get_group_snapshot (#8): one group's dashboard data from one statement,
// so every part reflects the same ledger, even while saves land.
import { randomUUID } from 'node:crypto'
import { anonymousUser, permanentUser, rows, type User } from './api'
import {
  pgError,
  saveExpense,
  seededGroup,
  snapshot,
  stillPending,
  userTransaction,
  validArgs,
  type Fixture,
  type SaveResult,
} from './ledger'
import { arrayOf, body, num, obj, str, type Infer } from '../body'

const isSnapshot = obj({
  group: obj({ id: str, ledger_revision: str, default_currency: str }),
  members: arrayOf(obj({ id: str, sort_order: num })),
  balances: arrayOf(
    obj({
      member_id: str,
      paid_minor: str,
      owed_minor: str,
      settled_out_minor: str,
      settled_in_minor: str,
      net_minor: str,
    }),
  ),
  expenses: arrayOf(
    obj({
      id: str,
      payer_member_id: str,
      group_amount_minor: str,
      amount_minor: str,
    }),
  ),
  splits: arrayOf(obj({ expense_id: str, member_id: str, owed_minor: str })),
  settlements: arrayOf(
    obj({ from_member: str, to_member: str, group_amount_minor: str }),
  ),
})
type Snapshot = Infer<typeof isSnapshot>

async function read(user: User, groupId: string): Promise<Snapshot> {
  return body('read', await snapshot(user, groupId), isSnapshot)
}

/**
 * The snapshot agrees with itself: the balances it reports are exactly
 * what its own expenses, splits and settlements add up to, and every
 * expense has its splits. A torn read (balances from before a save,
 * activity from after) fails here.
 */
function expectConsistent(s: Snapshot) {
  const net = new Map<string, bigint>()
  const add = (id: string, v: bigint) => net.set(id, (net.get(id) ?? 0n) + v)
  for (const e of s.expenses)
    add(e.payer_member_id, BigInt(e.group_amount_minor))
  for (const p of s.splits) add(p.member_id, -BigInt(p.owed_minor))
  for (const t of s.settlements) {
    add(t.from_member, BigInt(t.group_amount_minor))
    add(t.to_member, -BigInt(t.group_amount_minor))
  }
  for (const b of s.balances) {
    expect(BigInt(b.net_minor)).toBe(net.get(b.member_id) ?? 0n)
  }
  expect(s.balances.reduce((sum, b) => sum + BigInt(b.net_minor), 0n)).toBe(0n)
  const withSplits = new Set(s.splits.map((p) => p.expense_id))
  expect(s.expenses.every((e) => withSplits.has(e.id))).toBe(true)
  expect(withSplits.size).toBe(s.expenses.length)
}

describe('get_group_snapshot', () => {
  let alice: User
  let japan: Fixture

  beforeAll(async () => {
    alice = await anonymousUser()
    japan = await seededGroup(alice, 'grp_japan_2024')
  })

  it('returns the group with every amount and the revision as strings', async () => {
    const s = await read(alice, japan.groupId)
    expect(s.group).toMatchObject({ id: japan.groupId, ledger_revision: '0' })
    expect(s.members.map((m) => m.id)).toEqual(japan.members.map((m) => m.id))
    expect(s.expenses.length).toBeGreaterThan(0)
    for (const e of s.expenses) {
      expect(typeof e.amount_minor).toBe('string')
      expect(typeof e.group_amount_minor).toBe('string')
    }
    for (const b of s.balances) expect(typeof b.net_minor).toBe('string')
    expect(JSON.stringify(s)).not.toContain('email')
    expectConsistent(s)
  })

  it('matches the direct reads (#54 selects) when nothing is writing', async () => {
    const s = await read(alice, japan.groupId)
    const balances = await rows(
      alice,
      `group_balances?group_id=eq.${japan.groupId}&select=member_id,net_minor:net_minor::text`,
    )
    expect(
      Object.fromEntries(balances.map((b) => [b.member_id, b.net_minor])),
    ).toEqual(
      Object.fromEntries(s.balances.map((b) => [b.member_id, b.net_minor])),
    )
    const expenses = await rows(
      alice,
      `expenses?group_id=eq.${japan.groupId}&select=id`,
    )
    expect(new Set(expenses.map((e) => e.id))).toEqual(
      new Set(s.expenses.map((e) => e.id)),
    )
  })

  it.each([
    ['another user', async () => permanentUser(), (f: Fixture) => f.groupId],
    ['a group that does not exist', async () => alice, () => randomUUID()],
  ])('NULL for %s', async (_label, who, groupOf) => {
    const res = await snapshot(await who(), groupOf(japan))
    expect(res.status).toBe(200)
    expect(res.body).toBeNull()
  })

  it('no session: no access', async () => {
    const res = await snapshot(null, japan.groupId)
    expect([401, 403]).toContain(res.status)
    expect(pgError(res).code).toBe('42501')
  })

  it('does not wait for a save in progress, and shows it only once committed', async () => {
    const before = await read(alice, japan.groupId)
    const tx = await userTransaction(alice)
    let saved: SaveResult
    try {
      saved = await tx.save(await validArgs(japan))
      // The save holds the group lock; the read takes none.
      const during = snapshot(alice, japan.groupId)
      expect(await stillPending(during, 2_000)).toBe(false)
      const d = body('snapshot', await during, isSnapshot)
      expect(d.group.ledger_revision).toBe(before.group.ledger_revision)
      expect(d.expenses).toHaveLength(before.expenses.length)
      await tx.done('commit')
    } catch (e) {
      await tx.done('rollback')
      throw e
    }
    const after = await read(alice, japan.groupId)
    expect(after.group.ledger_revision).toBe(saved.ledger_revision)
    expect(after.expenses.map((e) => e.id)).toContain(saved.expense_id)
    expectConsistent(after)
  })

  it('stays consistent while saves land concurrently', async () => {
    const bob = await anonymousUser()
    const g = await seededGroup(bob, 'grp_camping')
    const base = await read(bob, g.groupId)
    const saves = Array.from({ length: 12 }, async (_, i) => {
      await new Promise((r) => setTimeout(r, i * 5))
      return saveExpense(
        bob,
        await validArgs(g, { p_amount_minor: String(1000 + i * 7) }),
      )
    })
    const reads = Array.from({ length: 24 }, async (_, i) => {
      await new Promise((r) => setTimeout(r, i * 3))
      return read(bob, g.groupId)
    })
    const [saved, snapshots] = await Promise.all([
      Promise.all(saves),
      Promise.all(reads),
    ])
    expect(saved.every((r) => r.status === 200)).toBe(true)
    for (const s of [...snapshots, await read(bob, g.groupId)]) {
      expectConsistent(s)
      // Every save adds one expense and one revision: the two move together.
      expect(
        BigInt(s.group.ledger_revision) - BigInt(base.group.ledger_revision),
      ).toBe(BigInt(s.expenses.length - base.expenses.length))
    }
  })
})
