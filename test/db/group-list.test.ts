// get_group_list (#8): the sidebar's read. Every visible group with its
// members and all its balances from one snapshot, in the same shape as
// get_group_snapshot, so the sidebar and the dashboard validate the same
// data the same way.
import { anonymousUser, permanentUser, rest, type User } from './api'
import {
  pgError,
  saveExpense,
  seededGroup,
  snapshot,
  validArgs,
  type Fixture,
} from './ledger'
import { arrayOf, body, obj, str, type Infer } from '../body'

const isEntry = obj({
  group: obj({ id: str, created_at: str, ledger_revision: str }),
  members: arrayOf(obj({ id: str })),
  balances: arrayOf(obj({ member_id: str, net_minor: str })),
})
type Entry = Infer<typeof isEntry>

function list(user: User | null) {
  return rest(user, 'rpc/get_group_list', { method: 'POST', body: {} })
}

async function read(user: User): Promise<Entry[]> {
  return body('read', await list(user), arrayOf(isEntry))
}

/** The same rule as lib/dashboard balancesByMember. */
function expectReconciles(e: Entry) {
  const ids = e.members.map((m) => m.id).sort()
  expect(e.balances.map((b) => b.member_id).sort()).toEqual(ids)
  expect(e.balances.reduce((s, b) => s + BigInt(b.net_minor), 0n)).toBe(0n)
}

describe('get_group_list', () => {
  let alice: User
  let apt: Fixture

  beforeAll(async () => {
    alice = await anonymousUser()
    apt = await seededGroup(alice, 'grp_apt_4b')
  })

  it("lists the caller's groups, newest first, each reconciling", async () => {
    const entries = await read(alice)
    expect(entries).toHaveLength(5)
    const order = [...entries].sort(
      (a, b) =>
        Date.parse(b.group.created_at) - Date.parse(a.group.created_at) ||
        (a.group.id < b.group.id ? -1 : 1),
    )
    expect(entries.map((e) => e.group.id)).toEqual(order.map((e) => e.group.id))
    for (const e of entries) expectReconciles(e)
    expect(JSON.stringify(entries)).not.toContain('email')
  })

  it('agrees with get_group_snapshot for every group', async () => {
    for (const e of await read(alice)) {
      const s = body('snapshot', await snapshot(alice, e.group.id), isEntry)
      expect(e.group).toEqual(s.group)
      expect(e.members).toEqual(s.members)
      expect(e.balances).toEqual(s.balances)
    }
  })

  it('an empty array for a user with no groups; no access without a session', async () => {
    expect(await read(await permanentUser())).toEqual([])
    const anon = await list(null)
    expect([401, 403]).toContain(anon.status)
    expect(pgError(anon).code).toBe('42501')
  })

  it("never shows another guest's groups", async () => {
    const bob = await anonymousUser()
    const bobApt = await seededGroup(bob, 'grp_apt_4b')
    const ids = (await read(alice)).map((e) => e.group.id)
    expect(ids).toContain(apt.groupId)
    expect(ids).not.toContain(bobApt.groupId)
  })

  it('stays consistent while saves land concurrently', async () => {
    const carol = await anonymousUser()
    const g = await seededGroup(carol, 'grp_apt_4b') // 3 members
    const mine = (es: Entry[]) => {
      const e = es.find((x) => x.group.id === g.groupId)!
      return {
        revision: BigInt(e.group.ledger_revision),
        net: BigInt(e.balances.find((b) => b.member_id === g.me.id)!.net_minor),
      }
    }
    const base = mine(await read(carol))
    // carol pays 3.00 split three ways: +2.00 on her net per save.
    const saves = Array.from({ length: 10 }, async (_, i) => {
      await new Promise((r) => setTimeout(r, i * 5))
      return saveExpense(carol, await validArgs(g, { p_amount_minor: '300' }))
    })
    const reads = Array.from({ length: 20 }, async (_, i) => {
      await new Promise((r) => setTimeout(r, i * 3))
      return read(carol)
    })
    const [saved, lists] = await Promise.all([
      Promise.all(saves),
      Promise.all(reads),
    ])
    expect(saved.every((r) => r.status === 200)).toBe(true)
    for (const l of [...lists, await read(carol)]) {
      for (const e of l) expectReconciles(e)
      // The revision and the net come from the same ledger state.
      const now = mine(l)
      expect(now.net - base.net).toBe(200n * (now.revision - base.revision))
    }
  })
})
