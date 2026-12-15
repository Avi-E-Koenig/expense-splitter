// seed_guest(): FM's sample data, imported for a real anonymous user
// through the money schema. Idempotent, safe under concurrent calls, and
// faithful to the sample (balances, split amounts, the FM edge cases).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { anonymousUser, seedGuest, type SeededGroup, type User } from './api'
import type pg from 'pg'
import { pool } from './pool'

type Sample = {
  groups: {
    id: string
    members: { id: string }[]
    expenses: {
      id: string
      description: string
      currency: string
      splits: { memberId: string; amount: number }[]
    }[]
    settlements: { id: string }[]
  }[]
}

const sample = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../data/sample-groups.json', import.meta.url)),
    'utf8',
  ),
) as Sample

async function seeded(user: User): Promise<SeededGroup[]> {
  const res = await seedGuest(user)
  if (res.status !== 200) throw new Error(JSON.stringify(res))
  return res.body as SeededGroup[]
}

describe('seed_guest', () => {
  let guest: User
  let groups: SeededGroup[]

  beforeAll(async () => {
    guest = await anonymousUser()
    groups = await seeded(guest)
  })

  it("seeds FM's five groups in the sample's order, owned by the guest", async () => {
    expect(groups.map((g) => g.sample_id)).toEqual(
      sample.groups.map((g) => g.id),
    )
    const { rows } = await pool.query(
      'select count(*)::int as n from public.groups where owner_id = $1',
      [guest.id],
    )
    expect(rows[0].n).toBe(5)
  })

  it('holds the sample data verbatim', async () => {
    const { rows } = await pool.query(
      'select data from seed.sample_data where id = 1',
    )
    expect(rows[0].data).toEqual(sample)
  })

  it('is idempotent: a second call returns the same groups and adds nothing', async () => {
    expect(await seeded(guest)).toEqual(groups)
    const { rows } = await pool.query(
      `select (select count(*) from public.groups where owner_id = $1)::int as groups,
              (select count(*) from public.guest_seeds where user_id = $1)::int as marks`,
      [guest.id],
    )
    expect(rows[0]).toEqual({ groups: 5, marks: 1 })
  })

  it('is safe under concurrent calls: one seed, every caller gets it', async () => {
    const fresh = await anonymousUser()
    const results = await Promise.all(
      Array.from({ length: 8 }, () => seeded(fresh)),
    )
    for (const r of results) expect(r).toEqual(results[0])
    const { rows } = await pool.query(
      `select (select count(*) from public.groups where owner_id = $1)::int as groups,
              (select count(*) from public.members m join public.groups g
                  on g.id = m.group_id where g.owner_id = $1)::int as members`,
      [fresh.id],
    )
    expect(rows[0]).toEqual({
      groups: 5,
      members: sample.groups.reduce((n, g) => n + g.members.length, 0),
    })
  })

  it('makes the guest the first member of each group, and nobody else a user', async () => {
    const { rows } = await pool.query(
      `select m.sort_order, m.user_id, m.email
         from public.members m join public.groups g on g.id = m.group_id
        where g.owner_id = $1`,
      [guest.id],
    )
    for (const m of rows) {
      expect(m.user_id).toBe(m.sort_order === 0 ? guest.id : null)
      expect(m.email).toBeNull()
    }
  })

  it('imports every expense and settlement, and every group nets to zero', async () => {
    const { rows } = await pool.query(
      `select g.sample_id,
              (select count(*) from public.expenses e where e.group_id = g.id)::int as expenses,
              (select count(*) from public.settlements s where s.group_id = g.id)::int as settlements,
              (select sum(b.net_minor) from public.group_balances b where b.group_id = g.id)::int as net
         from public.groups g where g.owner_id = $1`,
      [guest.id],
    )
    expect(rows).toHaveLength(5)
    for (const r of rows) {
      const g = sample.groups.find((s) => s.id === r.sample_id)!
      expect(r).toMatchObject({
        expenses: g.expenses.length,
        settlements: g.settlements.length,
        net: 0,
      })
    }
  })

  it("recomputes FM's split amounts, except four payer-first tie-breaks", async () => {
    // Our rule (plan §12.4): leftover minor units go to the payer first,
    // then member order. FM's file agrees everywhere except four equal
    // splits where it skipped the payer; there the payer gets a cent that FM
    // gave to the last member, by member order, to receive one. Same members (exclusions
    // included), same totals, at most 1 minor unit apart.
    const { rows } = await pool.query(
      `select g.sample_id, e.description, m.sort_order, s.share_minor::int
         from public.expense_splits s
         join public.expenses e on e.id = s.expense_id
         join public.members m on m.id = s.member_id
         join public.groups g on g.id = e.group_id
        where g.owner_id = $1`,
      [guest.id],
    )
    const actual = new Map<string, number>(
      rows.map((r) => [
        `${r.sample_id}|${r.description}|${r.sort_order}`,
        r.share_minor,
      ]),
    )
    const expected = new Map<string, number>()
    for (const g of sample.groups) {
      const order = new Map(g.members.map((m, i) => [m.id, i]))
      for (const e of g.expenses) {
        const scale = 10 ** (e.currency === 'JPY' ? 0 : 2)
        for (const s of e.splits) {
          expected.set(
            `${g.id}|${e.description}|${order.get(s.memberId)}`,
            Math.round(s.amount * scale),
          )
        }
      }
    }
    expect([...actual.keys()].sort()).toEqual([...expected.keys()].sort())
    const differences = [...expected]
      .filter(([key, fm]) => actual.get(key) !== fm)
      .map(([key, fm]) => `${key}: FM ${fm}, ours ${actual.get(key)}`)
    expect(differences.sort()).toEqual(
      [
        // Drew (2) paid both: one extra cent, to Drew instead of Riley (0).
        'grp_apt_4b|Internet (monthly)|0: FM 2667, ours 2666',
        'grp_apt_4b|Internet (monthly)|2: FM 2666, ours 2667',
        'grp_apt_4b|Netflix subscription|0: FM 767, ours 766',
        'grp_apt_4b|Netflix subscription|2: FM 766, ours 767',
        // Ethan (3) paid: Ethan gets the cent, Priya (2) gives it up.
        'grp_office_lunch|Coffee beans for the office|2: FM 474, ours 473',
        'grp_office_lunch|Coffee beans for the office|3: FM 473, ours 474',
        // Chloe (2) paid: Chloe gets the cent, Ben (1) gives it up.
        'grp_birthday|Decorations and balloons|1: FM 1063, ours 1062',
        'grp_birthday|Decorations and balloons|2: FM 1062, ours 1063',
      ].sort(),
    )
  })

  it('returns only the groups the guest can still read', async () => {
    const fresh = await anonymousUser()
    const first = await seeded(fresh)
    await pool.query(
      `update public.members set removed_at = now()
        where group_id = $1 and user_id = $2`,
      [first[0].group_id, fresh.id],
    )
    expect(await seeded(fresh)).toEqual(first.slice(1))
  })

  it('rolls a failed import back completely: no groups, no marker', async () => {
    const fresh = await anonymousUser()
    const c = await pool.connect()
    try {
      await c.query('begin')
      // Break the last group's first expense, so four groups import first.
      await c.query(
        `update seed.sample_data
            set data = jsonb_set(data, '{groups,4,expenses,0,category}', '"Nope"')
          where id = 1`,
      )
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: fresh.id, is_anonymous: true }),
      ])
      await c.query('savepoint before_seed')
      await expect(
        c.query('select * from public.seed_guest()'),
      ).rejects.toThrow('SEED_UNKNOWN_CATEGORY')
      await c.query('rollback to savepoint before_seed')
      const { rows } = await c.query(
        `select (select count(*) from public.groups where owner_id = $1)::int as groups,
                (select count(*) from public.guest_seeds where user_id = $1)::int as marks`,
        [fresh.id],
      )
      expect(rows[0]).toEqual({ groups: 0, marks: 0 })
    } finally {
      await c.query('rollback')
      c.release()
    }
  })

  describe('conversion to a permanent account', () => {
    const asGuest = async (c: pg.PoolClient, user: User) => {
      await c.query(`select set_config('request.jwt.claims', $1, false)`, [
        JSON.stringify({ sub: user.id, is_anonymous: true }),
      ])
    }

    it('an old anonymous JWT is refused once the account is permanent', async () => {
      const fresh = await anonymousUser()
      await pool.query(
        'update auth.users set is_anonymous = false where id = $1',
        [fresh.id],
      )
      const res = await seedGuest(fresh)
      expect(res.status).toBe(403)
      expect(res.body).toMatchObject({ message: 'NOT_ANONYMOUS' })
    })

    it('a conversion waits for a seed in progress', async () => {
      const fresh = await anonymousUser()
      const seeder = await pool.connect()
      const converter = await pool.connect()
      try {
        await seeder.query('begin')
        await asGuest(seeder, fresh)
        await seeder.query('select * from public.seed_guest()')
        // The seed holds the user's row FOR SHARE until it commits.
        await converter.query("set lock_timeout = '500ms'")
        await expect(
          converter.query(
            'update auth.users set is_anonymous = false where id = $1',
            [fresh.id],
          ),
        ).rejects.toMatchObject({ code: '55P03' })
        await seeder.query('commit')
      } finally {
        await seeder.query('rollback').catch(() => {})
        await seeder.query('reset all')
        seeder.release()
        await converter.query('reset all')
        converter.release()
      }
    })

    it('a seed that starts during a conversion waits, then refuses', async () => {
      const fresh = await anonymousUser()
      const seeder = await pool.connect()
      const converter = await pool.connect()
      try {
        await converter.query('begin')
        await converter.query(
          'update auth.users set is_anonymous = false where id = $1',
          [fresh.id],
        )
        await asGuest(seeder, fresh)
        const pid = (await seeder.query('select pg_backend_pid() as pid'))
          .rows[0].pid
        const seeding = seeder.query('select * from public.seed_guest()').then(
          () => null,
          (e: Error) => e,
        )
        // Wait until the seed is blocked on the row lock, then commit.
        for (let i = 0; i < 50; i++) {
          const { rows } = await pool.query(
            'select wait_event_type from pg_stat_activity where pid = $1',
            [pid],
          )
          if (rows[0]?.wait_event_type === 'Lock') break
          await new Promise((r) => setTimeout(r, 50))
        }
        await converter.query('commit')
        expect((await seeding)?.message).toBe('NOT_ANONYMOUS')
        const { rows } = await pool.query(
          'select count(*)::int as n from public.groups where owner_id = $1',
          [fresh.id],
        )
        expect(rows[0].n).toBe(0)
      } finally {
        await converter.query('rollback').catch(() => {})
        await seeder.query('reset all')
        seeder.release()
        converter.release()
      }
    })
  })

  describe('FM edge cases', () => {
    async function expense(sampleGroup: string, description: string) {
      const { rows } = await pool.query(
        `select e.amount_minor, e.currency, e.fx_rate::text, e.fx_source,
                e.group_amount_minor, e.split_type, e.recurring_badge,
                array_agg(m.sort_order order by m.sort_order) as members,
                array_agg(s.share_minor order by m.sort_order) as shares,
                array_agg(s.owed_minor order by m.sort_order) as owed,
                array_agg(s.input_value::text order by m.sort_order) as inputs
           from public.expenses e
           join public.groups g on g.id = e.group_id
           join public.expense_splits s on s.expense_id = e.id
           join public.members m on m.id = s.member_id
          where g.owner_id = $1 and g.sample_id = $2 and e.description = $3
          group by e.id`,
        [guest.id, sampleGroup, description],
      )
      expect(rows).toHaveLength(1)
      return rows[0]
    }

    it('¥4,850 / 4: yen shares 1213/1213/1212/1212, the USD total rounded half-even', async () => {
      const e = await expense('grp_japan_2024', 'Fushimi Inari snacks & drinks')
      expect(e.shares.map(Number)).toEqual([1213, 1213, 1212, 1212])
      // 4850 × 0.0067 = 32.495 USD = 3249.5 cents → half-even 3250.
      expect(Number(e.group_amount_minor)).toBe(3250)
      expect(e.owed.map(Number)).toEqual([813, 813, 812, 812])
      expect(e).toMatchObject({ fx_rate: '0.0067', fx_source: 'seed' })
    })

    it('$34.99 / 5: the payer (Rachel) and then member order get the 4 extra cents', async () => {
      const e = await expense('grp_camping', 'Cooler and ice')
      expect(e.shares.map(Number)).toEqual([700, 700, 700, 700, 699])
    })

    it('JPY settlement in a USD group converts at its seed rate', async () => {
      const { rows } = await pool.query(
        `select s.amount_minor, s.currency, s.fx_rate::text,
                s.group_amount_minor
           from public.settlements s join public.groups g on g.id = s.group_id
          where g.owner_id = $1 and g.sample_id = 'grp_japan_2024'
            and s.currency = 'JPY'`,
        [guest.id],
      )
      expect(rows).toEqual([
        {
          amount_minor: '8500',
          currency: 'JPY',
          fx_rate: '0.0067',
          group_amount_minor: '5695',
        },
      ])
    })

    it('a $0 share stays a split (Jake drove)', async () => {
      const e = await expense('grp_camping', 'Gas for the drive')
      expect(e.split_type).toBe('exact')
      expect(e.shares.map(Number)).toEqual([0, 1635, 1635, 1635, 1635])
      expect(e.inputs).toEqual(['0.0', '16.35', '16.35', '16.35', '16.35'])
    })

    it('an excluded member has no split (Taylor skipped the castle)', async () => {
      const e = await expense('grp_japan_2024', 'Osaka Castle entry')
      expect(e.members).toEqual([0, 1, 2])
    })

    it('keeps percentage and share inputs', async () => {
      const pct = await expense('grp_office_lunch', 'Sushi lunch')
      expect(pct.inputs).toEqual(['30', '20', '30', '20'])
      expect(pct.shares.map(Number)).toEqual([2676, 1784, 2676, 1784])
      const shares = await expense(
        'grp_japan_2024',
        'Izakaya dinner in Dotonbori',
      )
      expect(shares.inputs).toEqual(['2', '2', '1', '1'])
    })

    it('EUR at 1.08 and the recurring badge', async () => {
      const eur = await expense(
        'grp_japan_2024',
        'Group travel insurance (EU provider)',
      )
      expect(Number(eur.group_amount_minor)).toBe(10368)
      const rent = await expense('grp_apt_4b', 'January rent')
      expect(rent.recurring_badge).toBe('monthly')
    })
  })
})
