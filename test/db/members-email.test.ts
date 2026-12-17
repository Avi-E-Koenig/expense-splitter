// Members by email (#19) as real users through the API: add_member's
// optional email, set_member_email, remove_member clearing it, and
// claim_member_links() linking the caller's verified address
// (docs/members-email.md is the contract). Plus the JS/SQL normalization
// differential, the CHECK, the reads, and the races with #28's deletion,
// Auth email changes and the owner's writes.
import { randomUUID } from 'node:crypto'
import { normalizeMemberEmail } from '../../lib/groups/member-email'
import { anonymousUser, permanentUser, rest, type User } from './api'
import {
  addMember,
  expectError,
  newGroup,
  revision,
  rpc,
  type CreateResult,
} from './groups'
import {
  pgError,
  snapshot,
  userTransaction,
  waitsOnAdvisoryLock,
} from './ledger'
import { pool } from './pool'
import { addedMember, body } from '../body'

type Claimed = { group_id: string; group_name: string; member_id: string }
type EmailResult = {
  group_id: string
  member_id: string
  invite_pending: boolean
  replayed: boolean
  ledger_revision: string
}

const address = (tag = 'inv') => `${tag}-${randomUUID()}@example.test`

/** A verified permanent user signed in with `email`. */
async function invitee(email = address()): Promise<User & { email: string }> {
  return { ...(await permanentUser(email)), email }
}

const claim = (who: User | null) => rpc(who, 'claim_member_links', {})

function addWithEmail(
  owner: User,
  groupId: string,
  name: string,
  email: string | null,
  requestId = randomUUID(),
) {
  return rpc(owner, 'add_member', {
    p_group_id: groupId,
    p_request_id: requestId,
    p_name: name,
    p_avatar_color: '#F59E0B',
    p_email: email,
  })
}

function setEmail(
  owner: User,
  groupId: string,
  memberId: string,
  email: string | null,
  requestId = randomUUID(),
) {
  return rpc(owner, 'set_member_email', {
    p_group_id: groupId,
    p_request_id: requestId,
    p_member_id: memberId,
    p_email: email,
  })
}

async function row(id: string) {
  const { rows } = await pool.query<{
    user_id: string | null
    email: string | null
    invite_pending: boolean
    removed_at: Date | null
    account_deleted_at: Date | null
  }>(
    `select user_id, email, invite_pending, removed_at, account_deleted_at
       from public.members where id = $1`,
    [id],
  )
  return rows[0]!
}

async function invited(
  owner: User,
  g: CreateResult,
  name: string,
  email: string,
) {
  const res = await addWithEmail(owner, g.group_id, name, email)
  return body('invited', res, addedMember).member_id
}

async function backendPid(client: { query: typeof pool.query }) {
  const { rows } = await client.query<{ pid: number }>(
    'select pg_backend_pid() as pid',
  )
  return rows[0]!.pid
}

/** Whether backend `pid` waits on any ungranted lock (a row lock included). */
async function waitsOnAnyLock(pid: number, ms = 5_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const { rows } = await pool.query(
      'select 1 from pg_catalog.pg_locks where pid = $1 and not granted',
      [pid],
    )
    if (rows.length > 0) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return false
}

/**
 * An uncommitted transaction as `user` (role authenticated) with extra JWT
 * claims: delete_account_data needs a fresh amr, which userTransaction
 * doesn't set.
 */
async function claimsTransaction(user: User, extra: Record<string, unknown>) {
  const client = await pool.connect()
  await client.query('begin')
  await client.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({
      sub: user.id,
      role: 'authenticated',
      is_anonymous: user.anonymous,
      ...extra,
    }),
  ])
  await client.query('set local role authenticated')
  return {
    query: (sql: string, params: unknown[] = []) => client.query(sql, params),
    done: async (how: 'commit' | 'rollback') => {
      try {
        await client.query(how)
      } finally {
        client.release()
      }
    },
  }
}

/** Whether some backend running `fn` waits on an advisory lock. */
async function blockedOnAdvisoryLock(fn: string, ms = 5_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const { rows } = await pool.query(
      `select 1 from pg_catalog.pg_locks l
         join pg_catalog.pg_stat_activity a on a.pid = l.pid
        where l.locktype = 'advisory' and not l.granted
          and a.query like '%' || $1 || '%'`,
      [fn],
    )
    if (rows.length > 0) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return false
}

describe('normalization: JS and SQL agree', () => {
  const cp = (...p: number[]) => String.fromCodePoint(...p)
  const corpus = [
    'sam@example.com',
    'Sam@Example.COM',
    '  sam@example.com  ',
    `\t\n\u000b\f\r sam@example.com ${cp(0xa0)}${cp(0x2028)}${cp(0x2029)}${cp(0xfeff)}${cp(0x3000)}`,
    `${cp(0x1680)}${cp(0x2000)}${cp(0x200a)}${cp(0x202f)}${cp(0x205f)}sam@example.com`,
    `sam${cp(0xa0)}x@example.com`,
    `sam${cp(0x2028)}x@example.com`,
    `${cp(0x130)}van@example.com`,
    `${cp(0x131)}van@example.com`,
    `stra${cp(0xdf)}e@example.de`,
    `${cp(0x212a)}elvin@example.com`,
    `sam${cp(0x1f600)}@example.com`,
    `sam${cp(0x7f)}@example.com`,
    `sam${cp(0x1)}@example.com`,
    'IVAN@EXAMPLE.COM',
    `${'a'.repeat(308)}@example.com`,
    `${'a'.repeat(309)}@example.com`,
    'sam',
    '@example.com',
    'sam@',
    'sam@@example.com',
    'sam@exa@mple.com',
    'sam smith@example.com',
    '',
    '   ',
    '!#$%&*+-/=?^_`{|}~@example.com',
  ]

  it.each(corpus.map((c, i) => [i, c]))('case %i', async (_i, input) => {
    const { rows } = await pool.query<{ n: string | null }>(
      'select public.normalize_member_email($1) as n',
      [input],
    )
    expect(rows[0]!.n).toBe(normalizeMemberEmail(input as string))
  })
})

describe('the members.email CHECK', () => {
  let g: CreateResult
  let id: string
  beforeAll(async () => {
    const owner = await permanentUser()
    g = await newGroup(owner)
    id = await addMember(owner, g.group_id, 'Checked')
  })

  it.each(['Sam@Example.com', 'x', 'İvan@example.com', ' sam@example.com'])(
    'refuses a direct write of %j',
    async (bad) => {
      await expect(
        pool.query('update public.members set email = $1 where id = $2', [
          bad,
          id,
        ]),
      ).rejects.toMatchObject({ code: '23514' })
    },
  )

  it('allows NULL and a normalized address', async () => {
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query('update public.members set email = $1 where id = $2', [
        'sam@example.com',
        id,
      ])
      await client.query(
        'update public.members set email = null where id = $1',
        [id],
      )
    } finally {
      await client.query('rollback')
      client.release()
    }
  })
})

describe('claim_member_links', () => {
  it('links a verified match: the group appears, the email clears, one bump', async () => {
    const owner = await permanentUser()
    const g = await newGroup(owner, { p_name: 'Linking trip' })
    const who = await invitee()
    // Stored normalized, whatever the owner typed.
    const id = await invited(owner, g, 'Robin', `  ${who.email.toUpperCase()} `)
    expect(await row(id)).toMatchObject({
      email: who.email,
      invite_pending: true,
    })
    const before = BigInt(await revision(g.group_id))

    const res = await claim(who)
    expect(res.status).toBe(200)
    expect(res.body).toEqual<Claimed[]>([
      { group_id: g.group_id, group_name: 'Linking trip', member_id: id },
    ])
    expect(await row(id)).toMatchObject({
      user_id: who.id,
      email: null,
      invite_pending: false,
    })
    expect(BigInt(await revision(g.group_id))).toBe(before + 1n)
    const list = await rpc(who, 'get_group_list', {})
    expect(
      (list.body as { group: { id: string } }[]).map((x) => x.group.id),
    ).toContain(g.group_id)

    // Again: nothing to do, no bump.
    expect((await claim(who)).body).toEqual([])
    expect(BigInt(await revision(g.group_id))).toBe(before + 1n)
  })

  it('links every group with a match, ordered by name', async () => {
    const owner = await permanentUser()
    const who = await invitee()
    const b = await newGroup(owner, { p_name: 'Bravo' })
    const a = await newGroup(owner, { p_name: 'Alpha' })
    const ib = await invited(owner, b, 'Kim', who.email)
    const ia = await invited(owner, a, 'Kim', who.email)
    expect((await claim(who)).body).toEqual([
      { group_id: a.group_id, group_name: 'Alpha', member_id: ia },
      { group_id: b.group_id, group_name: 'Bravo', member_id: ib },
    ])
  })

  it('links nothing for an unverified email', async () => {
    const owner = await permanentUser()
    const g = await newGroup(owner)
    const who = await invitee()
    const id = await invited(owner, g, 'Unverified', who.email)
    await pool.query(
      'update auth.users set email_confirmed_at = null where id = $1',
      [who.id],
    )
    expect((await claim(who)).body).toEqual([])
    expect(await row(id)).toMatchObject({ user_id: null, email: who.email })
  })

  it('links nothing for a guest, even with an email on its auth row', async () => {
    const owner = await permanentUser()
    const g = await newGroup(owner)
    const guest = await anonymousUser()
    const email = address('guest')
    await pool.query(
      'update auth.users set email = $1, email_confirmed_at = now() where id = $2',
      [email, guest.id],
    )
    const id = await invited(owner, g, 'Guesty', email)
    expect((await claim(guest)).body).toEqual([])
    expect((await row(id)).user_id).toBeNull()
  })

  it('links nothing for a non-ASCII auth address', async () => {
    const owner = await permanentUser()
    const g = await newGroup(owner)
    const who = await invitee()
    const tag = randomUUID()
    const id = await invited(owner, g, 'Ivan', `ivan-${tag}@example.test`)
    await pool.query('update auth.users set email = $1 where id = $2', [
      `İvan-${tag}@example.test`,
      who.id,
    ])
    expect((await claim(who)).body).toEqual([])
    expect((await row(id)).user_id).toBeNull()
  })

  it('never links a removed, deleted or already-linked row, or into a group I am in', async () => {
    const owner = await permanentUser()
    const g = await newGroup(owner)
    const who = await invitee()
    // Legacy states the RPCs no longer produce, written directly.
    const removed = await addMember(owner, g.group_id, 'Removed')
    await pool.query(
      `update public.members set email = $1, removed_at = now() where id = $2`,
      [who.email, removed],
    )
    expect((await claim(who)).body).toEqual([])
    await pool.query('update public.members set email = null where id = $1', [
      removed,
    ])

    const deleted = await addMember(owner, g.group_id, 'Deleted')
    await pool.query(
      `update public.members set email = $1, account_deleted_at = now() where id = $2`,
      [who.email, deleted],
    )
    expect((await claim(who)).body).toEqual([])
    await pool.query('update public.members set email = null where id = $1', [
      deleted,
    ])

    // Already a member: the pending row stays pending.
    const other = await newGroup(owner)
    const mine = await addMember(owner, other.group_id, 'Me already')
    await pool.query('update public.members set user_id = $1 where id = $2', [
      who.id,
      mine,
    ])
    const pending = await invited(owner, other, 'Duplicate me', who.email)
    expect((await claim(who)).body).toEqual([])
    expect(await row(pending)).toMatchObject({
      user_id: null,
      invite_pending: true,
    })
  })

  it("#28: a deleted identity can't be relinked by a new account with its email", async () => {
    const owner = await permanentUser()
    const g = await newGroup(owner)
    const first = await invitee()
    const id = await invited(owner, g, 'Phoenix', first.email)
    expect((await claim(first)).body).toHaveLength(1)

    // The account is deleted the way the app does it: data, then Auth.
    const plan = (
      (await rpc(first, 'account_deletion_preview', {})).body as {
        plan: string | null
      }
    ).plan
    expect(
      (await rpc(first, 'delete_account_data', { p_plan: plan })).status,
    ).toBe(200)
    await pool.query('delete from auth.users where id = $1', [first.id])
    const deleted = await row(id)
    expect(deleted).toMatchObject({ user_id: null, email: null })
    expect(deleted.account_deleted_at).not.toBeNull()

    // Someone signs up with the same address and claims.
    const second = await invitee(first.email)
    expect((await claim(second)).body).toEqual([])
    expect(await row(id)).toMatchObject({ user_id: null, email: null })
    // And the owner can't point the row at the address again.
    expectError(
      await setEmail(owner, g.group_id, id, first.email),
      '22023',
      'MEMBER_ACCOUNT_DELETED',
    )
  })

  it("links nothing while #28's deletion marker exists", async () => {
    const owner = await permanentUser()
    const g = await newGroup(owner)
    const who = await invitee()
    const id = await invited(owner, g, 'Dying', who.email)
    await pool.query(
      'insert into public.account_deletions (user_id) values ($1)',
      [who.id],
    )
    expect((await claim(who)).body).toEqual([])
    expect((await row(id)).user_id).toBeNull()
    await pool.query(
      'delete from public.account_deletions where user_id = $1',
      [who.id],
    )
    expect((await claim(who)).body).toHaveLength(1)
  })

  it('needs a session', async () => {
    expect((await claim(null)).status).toBeGreaterThanOrEqual(400)
  })
})

describe('owner writes', () => {
  let owner: User
  let g: CreateResult
  beforeEach(async () => {
    owner = await permanentUser()
    g = await newGroup(owner)
  })

  it('a guest owner gets ANONYMOUS_USER for any email; names still work', async () => {
    const guest = await anonymousUser()
    const gg = await newGroup(guest)
    expectError(
      await addWithEmail(guest, gg.group_id, 'Pat', address()),
      '42501',
      'ANONYMOUS_USER',
    )
    expect((await addWithEmail(guest, gg.group_id, 'Pat', null)).status).toBe(
      200,
    )
    const id = await addMember(guest, gg.group_id, 'Lee')
    expectError(
      await setEmail(guest, gg.group_id, id, null),
      '42501',
      'ANONYMOUS_USER',
    )
  })

  it('refuses when only the JWT says anonymous (fail closed)', async () => {
    const id = await addMember(owner, g.group_id, 'Stale')
    const tx = await userTransaction({ ...owner, anonymous: true })
    try {
      await expect(
        tx.query('select public.set_member_email($1, $2, $3, $4)', [
          g.group_id,
          randomUUID(),
          id,
          address(),
        ]),
      ).rejects.toThrow('ANONYMOUS_USER')
    } finally {
      await tx.done('rollback')
    }
  })

  it('refuses when only the database says anonymous', async () => {
    const id = await addMember(owner, g.group_id, 'Dbanon')
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query(
        'update auth.users set is_anonymous = true where id = $1',
        [owner.id],
      )
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({
          sub: owner.id,
          role: 'authenticated',
          is_anonymous: false,
        }),
      ])
      await client.query('set local role authenticated')
      await expect(
        client.query('select public.set_member_email($1, $2, $3, $4)', [
          g.group_id,
          randomUUID(),
          id,
          address(),
        ]),
      ).rejects.toThrow('ANONYMOUS_USER')
    } finally {
      await client.query('rollback')
      client.release()
    }
  })

  it('only the owner', async () => {
    const id = await addMember(owner, g.group_id, 'Target')
    const stranger = await permanentUser()
    expectError(
      await setEmail(stranger, g.group_id, id, address()),
      '42501',
      'NOT_A_MEMBER',
    )
    const member = await invitee()
    await invited(owner, g, 'Member', member.email)
    await claim(member)
    expectError(
      await setEmail(member, g.group_id, id, address()),
      '42501',
      'NOT_OWNER',
    )
  })

  it('refuses invalid, duplicate (any case or padding), unknown and linked rows', async () => {
    const a = await addMember(owner, g.group_id, 'Ann')
    const b = await addMember(owner, g.group_id, 'Bob')
    expectError(
      await setEmail(owner, g.group_id, a, 'x'),
      '22023',
      'EMAIL_INVALID',
    )
    expectError(
      await setEmail(owner, g.group_id, a, 'İvan@example.com'),
      '22023',
      'EMAIL_INVALID',
    )
    const email = address()
    expect((await setEmail(owner, g.group_id, a, email)).status).toBe(200)
    expectError(
      await setEmail(owner, g.group_id, b, ` ${email.toUpperCase()}\t`),
      '22023',
      'DUPLICATE_EMAIL',
    )
    expectError(
      await addWithEmail(owner, g.group_id, 'Cy', email.toUpperCase()),
      '22023',
      'DUPLICATE_EMAIL',
    )
    expectError(
      await setEmail(owner, g.group_id, randomUUID(), address()),
      '22023',
      'MEMBER_NOT_FOUND',
    )
    // The owner's own member is linked.
    const own = (
      await pool.query<{ id: string }>(
        'select id from public.members where group_id = $1 and user_id = $2',
        [g.group_id, owner.id],
      )
    ).rows[0]!.id
    expectError(
      await setEmail(owner, g.group_id, own, address()),
      '22023',
      'MEMBER_LINKED',
    )
  })

  it('check order: removed+linked → MEMBER_LINKED, removed+deleted → MEMBER_ACCOUNT_DELETED, null too', async () => {
    const linked = await addMember(owner, g.group_id, 'Linked')
    const deleted = await addMember(owner, g.group_id, 'Deleted')
    const someone = await permanentUser()
    await pool.query(
      `update public.members set user_id = $1, removed_at = now() where id = $2`,
      [someone.id, linked],
    )
    await pool.query(
      `update public.members set account_deleted_at = now(), removed_at = now() where id = $1`,
      [deleted],
    )
    for (const email of [null, address()]) {
      expectError(
        await setEmail(owner, g.group_id, linked, email),
        '22023',
        'MEMBER_LINKED',
      )
      expectError(
        await setEmail(owner, g.group_id, deleted, email),
        '22023',
        'MEMBER_ACCOUNT_DELETED',
      )
    }
  })

  it('remove → set → restore: no invite comes back; a null cancel is a no-op', async () => {
    const email = address()
    const id = await invited(owner, g, 'Rory', email)
    const removed = await rpc(owner, 'remove_member', {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_member_id: id,
    })
    expect(removed.status).toBe(200)
    expect(await row(id)).toMatchObject({ email: null, invite_pending: false })

    expectError(
      await setEmail(owner, g.group_id, id, email),
      '22023',
      'MEMBER_REMOVED',
    )
    const rev = await revision(g.group_id)
    const cancel = await setEmail(owner, g.group_id, id, null)
    expect(cancel.status).toBe(200)
    expect(cancel.body).toMatchObject({
      invite_pending: false,
      ledger_revision: rev,
    })
    expect(await revision(g.group_id)).toBe(rev)

    const restored = await rpc(owner, 'restore_member', {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_member_id: id,
    })
    expect(restored.status).toBe(200)
    expect(await row(id)).toMatchObject({ email: null, invite_pending: false })
    const who = await invitee(email)
    expect((await claim(who)).body).toEqual([])
  })

  it('restore by name: takes a new address, refuses one for a deleted account', async () => {
    const id = await invited(owner, g, 'Quinn', address())
    await rpc(owner, 'remove_member', {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_member_id: id,
    })
    const email = address()
    const res = await addWithEmail(owner, g.group_id, 'quinn', email)
    expect(res.body).toMatchObject({ member_id: id, restored: true })
    expect(await row(id)).toMatchObject({ email, invite_pending: true })

    const gone = await addMember(owner, g.group_id, 'Gone')
    await pool.query(
      `update public.members set account_deleted_at = now(), removed_at = now() where id = $1`,
      [gone],
    )
    expectError(
      await addWithEmail(owner, g.group_id, 'Gone', address()),
      '22023',
      'MEMBER_ACCOUNT_DELETED',
    )
    expect(
      (await addWithEmail(owner, g.group_id, 'Gone', null)).body,
    ).toMatchObject({
      member_id: gone,
      restored: true,
    })
  })

  it('bumps the revision only when the stored email changes', async () => {
    const id = await addMember(owner, g.group_id, 'Bumpy')
    const r0 = await revision(g.group_id)
    expect((await setEmail(owner, g.group_id, id, null)).body).toMatchObject({
      ledger_revision: r0,
    })
    const email = address()
    await setEmail(owner, g.group_id, id, email)
    const r1 = await revision(g.group_id)
    expect(BigInt(r1)).toBe(BigInt(r0) + 1n)
    await setEmail(owner, g.group_id, id, email.toUpperCase())
    expect(await revision(g.group_id)).toBe(r1)
    await setEmail(owner, g.group_id, id, address())
    expect(BigInt(await revision(g.group_id))).toBe(BigInt(r1) + 1n)
  })

  it('replays a request, refuses another email under its id', async () => {
    const id = await addMember(owner, g.group_id, 'Replay')
    const request = randomUUID()
    const email = address()
    const first = await setEmail(owner, g.group_id, id, email, request)
    const again = await setEmail(owner, g.group_id, id, email, request)
    expect(again.body).toEqual({
      ...(first.body as EmailResult),
      replayed: true,
    })
    expectError(
      await setEmail(owner, g.group_id, id, address(), request),
      '23505',
      'IDEMPOTENCY_CONFLICT',
    )
    const req2 = randomUUID()
    await addWithEmail(owner, g.group_id, 'Replayer', address('a'), req2)
    expectError(
      await addWithEmail(owner, g.group_id, 'Replayer', address('b'), req2),
      '23505',
      'IDEMPOTENCY_CONFLICT',
    )
  })

  it('a name-only add_member hashes exactly as v1', async () => {
    const request = randomUUID()
    expect(
      (await addWithEmail(owner, g.group_id, 'Hashy', null, request)).status,
    ).toBe(200)
    const { rows } = await pool.query<{ same: boolean }>(
      `select r.request_hash = public.request_hash(jsonb_build_object(
                'op', 'add_member', 'v', 1, 'actor', $3::uuid, 'group', $1::uuid,
                'name', 'Hashy', 'avatar', '#F59E0B')) as same
         from public.ledger_receipts r
        where r.group_id = $1 and r.request_id = $2`,
      [g.group_id, request, owner.id],
    )
    expect(rows[0]!.same).toBe(true)
  })

  it('answers the same whether the address has an account or not', async () => {
    const taken = (await invitee()).email
    const free = address('free')
    const strip = (b: unknown) =>
      Object.fromEntries(
        Object.entries(b as Record<string, unknown>).filter(
          ([k]) => k !== 'member_id' && k !== 'ledger_revision',
        ),
      )
    const a = await addWithEmail(owner, g.group_id, 'Taken', taken)
    const b = await addWithEmail(owner, g.group_id, 'Free', free)
    expect(a.status).toBe(b.status)
    expect(strip(a.body)).toEqual(strip(b.body))
    const x = await addMember(owner, g.group_id, 'X')
    const y = await addMember(owner, g.group_id, 'Y')
    const c = await setEmail(owner, g.group_id, x, address('free2'))
    const d = await setEmail(owner, g.group_id, y, (await invitee()).email)
    expect(c.status).toBe(d.status)
    expect(strip(c.body)).toEqual(strip(d.body))
  })
})

describe('reads', () => {
  it('members see invite_pending in the snapshot and list, never the address', async () => {
    const owner = await permanentUser()
    const g = await newGroup(owner)
    const member = await invitee()
    await invited(owner, g, 'Member', member.email)
    await claim(member)
    const pending = await invited(owner, g, 'Pending', address())

    const snap = (await snapshot(member, g.group_id)).body as {
      members: { id: string; invite_pending: boolean }[]
    }
    expect(snap.members.find((m) => m.id === pending)?.invite_pending).toBe(
      true,
    )
    expect(JSON.stringify(snap)).not.toContain('@example.test')
    const list = (await rpc(member, 'get_group_list', {})).body as {
      group: { id: string }
      members: unknown[]
    }[]
    expect(list.find((x) => x.group.id === g.group_id)?.members).toEqual(
      snap.members,
    )

    const ok = await rest(
      member,
      `members?select=id,invite_pending&group_id=eq.${g.group_id}`,
    )
    expect(ok.status).toBe(200)
    const denied = await rest(
      member,
      `members?select=email&group_id=eq.${g.group_id}`,
    )
    expect(denied.status).toBeGreaterThanOrEqual(400)
    expect(pgError(denied).code).toBe('42501')
  })
})

describe('races', () => {
  it('a claim before delete_account_data: #28 waits, then anonymizes the new link', async () => {
    const owner = await permanentUser()
    const g = await newGroup(owner)
    const who = await invitee()
    const id = await invited(owner, g, 'Racer', who.email)
    const tx = await userTransaction(who)
    try {
      const claimed = await tx.query<{ r: Claimed[] }>(
        'select public.claim_member_links() as r',
      )
      expect(claimed.rows[0]!.r).toHaveLength(1)
      const plan = (
        (await rpc(who, 'account_deletion_preview', {})).body as {
          plan: string | null
        }
      ).plan
      const deletion = rpc(who, 'delete_account_data', { p_plan: plan })
      expect(await blockedOnAdvisoryLock('delete_account_data')).toBe(true)
      await tx.done('commit')
      expect((await deletion).status).toBe(200)
    } catch (e) {
      await tx.done('rollback').catch(() => {})
      throw e
    }
    expect(await row(id)).toMatchObject({ user_id: null, email: null })
    expect((await row(id)).account_deleted_at).not.toBeNull()
  })

  it('delete_account_data first: a waiting claim then links nothing while the Auth user remains', async () => {
    const owner = await permanentUser()
    const g = await newGroup(owner)
    const who = await invitee()
    const id = await invited(owner, g, 'Late', who.email)
    const plan = (
      (await rpc(who, 'account_deletion_preview', {})).body as {
        plan: string | null
      }
    ).plan
    // The deletion, held uncommitted with the owned-groups lock and the
    // marker written. A fresh sign-in (amr) is part of its contract.
    const deletion = await claimsTransaction(who, {
      amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }],
    })
    try {
      await deletion.query('select public.delete_account_data($1)', [plan])
      const claiming = claim(who)
      expect(await blockedOnAdvisoryLock('claim_member_links')).toBe(true)
      await deletion.done('commit')
      expect((await claiming).body).toEqual([])
    } catch (e) {
      await deletion.done('rollback').catch(() => {})
      throw e
    }
    expect((await row(id)).user_id).toBeNull()
    const { rows: users } = await pool.query(
      'select 1 from auth.users where id = $1',
      [who.id],
    )
    expect(users).toHaveLength(1)
    await pool.query('delete from auth.users where id = $1', [who.id])
    const { rows } = await pool.query(
      'select 1 from public.account_deletions where user_id = $1',
      [who.id],
    )
    expect(rows).toEqual([])
  })

  it('an Auth email change waits for the claim; the next claim matches only the new address', async () => {
    const owner = await permanentUser()
    const g1 = await newGroup(owner)
    const g2 = await newGroup(owner)
    const who = await invitee()
    const oldRow = await invited(owner, g1, 'Old', who.email)
    const fresh = address('new')
    const newRow = await invited(owner, g2, 'New', fresh)
    const tx = await userTransaction(who)
    const other = await pool.connect()
    try {
      const otherPid = await backendPid(other)
      const first = await tx.query<{ r: Claimed[] }>(
        'select public.claim_member_links() as r',
      )
      expect(first.rows[0]!.r.map((c) => c.member_id)).toEqual([oldRow])
      const change = other.query(
        'update auth.users set email = $1 where id = $2',
        [fresh, who.id],
      )
      // A real lock wait on the claim's FOR SHARE row lock.
      expect(await waitsOnAnyLock(otherPid)).toBe(true)
      await tx.done('commit')
      await change
    } catch (e) {
      await tx.done('rollback').catch(() => {})
      throw e
    } finally {
      other.release()
    }
    expect((await row(oldRow)).user_id).toBe(who.id)
    expect((await claim(who)).body).toEqual([
      expect.objectContaining({ group_id: g2.group_id, member_id: newRow }),
    ])
    expect((await row(newRow)).user_id).toBe(who.id)
  })

  it('an email confirmation waits for the claim; the next claim links', async () => {
    const owner = await permanentUser()
    const g = await newGroup(owner)
    const who = await invitee()
    const id = await invited(owner, g, 'Confirm', who.email)
    await pool.query(
      'update auth.users set email_confirmed_at = null where id = $1',
      [who.id],
    )
    const tx = await userTransaction(who)
    const other = await pool.connect()
    try {
      const otherPid = await backendPid(other)
      const first = await tx.query<{ r: Claimed[] }>(
        'select public.claim_member_links() as r',
      )
      expect(first.rows[0]!.r).toEqual([])
      const confirm = other.query(
        'update auth.users set email_confirmed_at = now() where id = $1',
        [who.id],
      )
      expect(await waitsOnAnyLock(otherPid)).toBe(true)
      await tx.done('commit')
      await confirm
    } catch (e) {
      await tx.done('rollback').catch(() => {})
      throw e
    } finally {
      other.release()
    }
    expect((await row(id)).user_id).toBeNull()
    expect((await claim(who)).body).toHaveLength(1)
    expect((await row(id)).user_id).toBe(who.id)
  })

  it('a claim waits for remove_member, then links nothing', async () => {
    const owner = await permanentUser()
    const g = await newGroup(owner)
    const who = await invitee()
    const id = await invited(owner, g, 'Leaving', who.email)
    const tx = await userTransaction(owner)
    try {
      await tx.query('select public.remove_member($1, $2, $3)', [
        g.group_id,
        randomUUID(),
        id,
      ])
      const claiming = claim(who)
      expect(await blockedOnAdvisoryLock('claim_member_links')).toBe(true)
      await tx.done('commit')
      expect((await claiming).body).toEqual([])
    } catch (e) {
      await tx.done('rollback').catch(() => {})
      throw e
    }
    expect((await row(id)).user_id).toBeNull()
  })

  it('a claim waits for set_member_email, then sees the new address', async () => {
    const owner = await permanentUser()
    const g = await newGroup(owner)
    const who = await invitee()
    const id = await invited(owner, g, 'Switch', who.email)
    const tx = await userTransaction(owner)
    try {
      await tx.query('select public.set_member_email($1, $2, $3, $4)', [
        g.group_id,
        randomUUID(),
        id,
        address('other'),
      ])
      const claiming = claim(who)
      expect(await blockedOnAdvisoryLock('claim_member_links')).toBe(true)
      await tx.done('commit')
      expect((await claiming).body).toEqual([])
    } catch (e) {
      await tx.done('rollback').catch(() => {})
      throw e
    }
    expect((await row(id)).user_id).toBeNull()
  })

  it('two claims by one user link each row once', async () => {
    const owner = await permanentUser()
    const g = await newGroup(owner)
    const who = await invitee()
    const id = await invited(owner, g, 'Twice', who.email)
    const rev = BigInt(await revision(g.group_id))
    const first = await userTransaction(who)
    const second = await userTransaction(who)
    try {
      const a = await first.query<{ r: Claimed[] }>(
        'select public.claim_member_links() as r',
      )
      expect(a.rows[0]!.r).toHaveLength(1)
      const b = second.query<{ r: Claimed[] }>(
        'select public.claim_member_links() as r',
      )
      // Postgres itself says the second claim waits on an advisory lock.
      expect(await waitsOnAdvisoryLock(second.pid)).toBe(true)
      await first.done('commit')
      expect((await b).rows[0]!.r).toEqual([])
      await second.done('commit')
    } catch (e) {
      await first.done('rollback').catch(() => {})
      await second.done('rollback').catch(() => {})
      throw e
    }
    expect((await row(id)).user_id).toBe(who.id)
    expect(BigInt(await revision(g.group_id))).toBe(rev + 1n)
  })
})
