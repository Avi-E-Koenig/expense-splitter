// Custom categories (#72, DB half of #14) as real users through the API:
// any active member (guests too) creates and deletes them; names trimmed
// like every text (trim_ws) and unique against the predefined nine and
// the group's own; icons from the set the UI renders; 50 a group under
// the group lock; delete moves the category's expenses to Other at the
// revision the member confirmed, bumping their version.
import { randomUUID } from 'node:crypto'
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
  otherCategory,
  saveExpense,
  userTransaction,
  waitsOnAdvisoryLock,
} from './ledger'
import { pool } from './pool'

type CategoryResult = {
  category_id: string
  replayed: boolean
  ledger_revision: string
}

const today = () => new Date().toISOString().slice(0, 10)

describe('category writes', () => {
  let owner: User
  let member: User
  let guest: User
  let stranger: User
  let g: CreateResult

  beforeAll(async () => {
    ;[owner, member, guest, stranger] = await Promise.all([
      permanentUser(),
      permanentUser(),
      anonymousUser(),
      permanentUser(),
    ])
    g = await newGroup(owner)
    for (const [u, name] of [
      [member, 'Mem'],
      [guest, 'Guest'],
    ] as const) {
      const id = await addMember(owner, g.group_id, name)
      await pool.query(`update public.members set user_id = $1 where id = $2`, [
        u.id,
        id,
      ])
    }
  })

  const create = (
    who: User | null,
    name: string,
    over: Record<string, unknown> = {},
  ) =>
    rpc(who, 'create_category', {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_name: name,
      p_icon: 'zap',
      ...over,
    })

  const del = (
    who: User,
    category: string,
    rev: string,
    over: Record<string, unknown> = {},
  ) =>
    rpc(who, 'delete_category', {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_category_id: category,
      p_expected_revision: rev,
      ...over,
    })

  async function newCategory(name: string, who = owner): Promise<string> {
    const res = await create(who, name)
    expect(res.status).toBe(200)
    return (res.body as CategoryResult).category_id
  }

  async function expenseIn(category: string): Promise<string> {
    const res = await saveExpense(owner, {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_amount_minor: '1000',
      p_currency: 'USD',
      p_payer_member_id: g.member_id,
      p_participant_ids: [g.member_id],
      p_occurred_on: today(),
      p_category_id: category,
      p_description: 'Thing',
    })
    expect(res.status).toBe(200)
    return (res.body as { expense_id: string }).expense_id
  }

  describe('create_category', () => {
    it('any member creates one, guests too; stored trimmed; the revision moves', async () => {
      const before = BigInt(await revision(g.group_id))
      const res = await create(member, '\t Gear ')
      expect(res.status).toBe(200)
      const r = res.body as CategoryResult
      expect(r).toEqual({
        category_id: expect.any(String),
        replayed: false,
        ledger_revision: String(before + 1n),
      })
      const { rows } = await pool.query(
        `select group_id, name, icon from public.categories where id = $1`,
        [r.category_id],
      )
      expect(rows[0]).toEqual({
        group_id: g.group_id,
        name: 'Gear',
        icon: 'zap',
      })
      expect((await create(guest, 'Visa fees')).status).toBe(200)
    })

    describe('the 40-character limit counts the NFC form', () => {
      // U+0958 has a singleton decomposition: NFC expands it to 2 code
      // points. "e" + U+0301 composes to 1. The limit is checked after NFC.
      const qa = '\u0958'
      const eAcute = 'e\u0301'
      it.each([
        ['at the limit only after expansion', qa.repeat(20), 40],
        ['at the limit only after contraction', eAcute.repeat(40), 40],
        ['under the limit only after contraction', eAcute + 'a'.repeat(39), 40],
      ])('%s', async (_l, name, length) => {
        const id = await newCategory(name)
        const { rows } = await pool.query(
          `select char_length(name) as n from public.categories where id = $1`,
          [id],
        )
        expect(rows[0].n).toBe(length)
      })

      it('NAME_INVALID when over it only after expansion', async () => {
        expectError(await create(owner, qa.repeat(21)), '22023', 'NAME_INVALID')
      })
    })

    it('stores the name in NFC', async () => {
      const id = await newCategory('Cre\u0300me')
      const { rows } = await pool.query(
        `select name from public.categories where id = $1`,
        [id],
      )
      expect(rows[0].name).toBe('Cr\u00e8me')
    })

    it('members see it through RLS; strangers do not', async () => {
      const id = await newCategory('Seen')
      const mine = await rest(member, `categories?select=id&id=eq.${id}`)
      expect(mine.body).toEqual([{ id }])
      const theirs = await rest(stranger, `categories?select=id&id=eq.${id}`)
      expect(theirs.body).toEqual([])
    })

    it('NOT_A_MEMBER for a stranger and for an unknown group', async () => {
      expectError(await create(stranger, 'X'), '42501', 'NOT_A_MEMBER')
      expectError(
        await create(owner, 'X', { p_group_id: randomUUID() }),
        '42501',
        'NOT_A_MEMBER',
      )
    })

    describe('DUPLICATE_NAME', () => {
      beforeAll(async () => {
        await newCategory('Dup')
        await newCategory('Caf\u00e9')
        await newCategory('\u03bf\u03b4\u03bf\u03c2')
      })

      it.each([
        ['the same custom name', 'Dup'],
        ['a different case and padding', '\tdUP '],
        ['a predefined name', 'food & drink'],
        ['Other', ' OTHER '],
        // One rule for every layer: NFC, then case-folded.
        ['the decomposed form of a composed name', 'Cafe\u0301'],
        ['its upper case, decomposed', 'CAFE\u0301'],
        ['Greek final sigma in upper case', '\u039f\u0394\u039f\u03a3'],
      ])('%s', async (_l, name) => {
        expectError(await create(owner, name), '22023', 'DUPLICATE_NAME')
      })
    })

    it("another group's custom name is free here", async () => {
      const other = await newGroup(stranger)
      expect(
        (
          await rpc(stranger, 'create_category', {
            p_group_id: other.group_id,
            p_request_id: randomUUID(),
            p_name: 'Seen',
            p_icon: 'bed',
          })
        ).status,
      ).toBe(200)
    })

    it.each<[string, Record<string, unknown>, string]>([
      ['a whitespace-only name', { p_name: '\t　﻿' }, 'NAME_INVALID'],
      ['a 41-char name', { p_name: 'x'.repeat(41) }, 'NAME_INVALID'],
      ['an icon the UI cannot render', { p_icon: 'skull' }, 'ICON_INVALID'],
      ['an icon in the wrong case', { p_icon: 'Zap' }, 'ICON_INVALID'],
      ['an empty icon', { p_icon: '' }, 'ICON_INVALID'],
    ])('rejects %s', async (_l, over, message) => {
      const rev = await revision(g.group_id)
      expectError(await create(owner, 'Valid', over), '22023', message)
      expect(await revision(g.group_id)).toBe(rev)
    })

    it.each(['p_group_id', 'p_request_id', 'p_name', 'p_icon'])(
      'NULL_INPUT: %s',
      async (field) => {
        expectError(
          await create(owner, 'N', { [field]: null }),
          '22004',
          'NULL_INPUT',
        )
      },
    )

    it('replays a double submit; another payload conflicts', async () => {
      const args = {
        p_group_id: g.group_id,
        p_request_id: randomUUID(),
        p_name: 'Once',
        p_icon: 'car',
      }
      const first = await rpc(owner, 'create_category', args)
      const again = await rpc(owner, 'create_category', args)
      expect(again.body).toEqual({ ...(first.body as object), replayed: true })
      expectError(
        await rpc(owner, 'create_category', { ...args, p_name: 'Twice' }),
        '23505',
        'IDEMPOTENCY_CONFLICT',
      )
    })

    it('50 a group: at 49, a second create waits on the lock, then CATEGORY_LIMIT', async () => {
      const h = await newGroup(owner)
      await pool.query(
        `insert into public.categories (group_id, name, icon)
         select $1, 'Filler ' || i, 'tag' from generate_series(1, 49) i`,
        [h.group_id],
      )
      const sql = `select public.create_category($1, $2, $3, 'zap')`
      const a = await userTransaction(owner)
      let aOpen = true
      let b: Awaited<ReturnType<typeof userTransaction>> | undefined
      try {
        b = await userTransaction(owner)
        await a.query(sql, [h.group_id, randomUUID(), 'Fiftieth'])
        const second = b.query(sql, [h.group_id, randomUUID(), 'Fifty-first'])
        second.catch(() => {})
        expect(await waitsOnAdvisoryLock(b.pid)).toBe(true)
        aOpen = false
        await a.done('commit')
        await expect(second).rejects.toThrow('CATEGORY_LIMIT')
      } finally {
        try {
          if (aOpen) await a.done('rollback')
        } finally {
          await b?.done('rollback')
        }
      }
      const { rows } = await pool.query(
        `select count(*)::int as n from public.categories where group_id = $1`,
        [h.group_id],
      )
      expect(rows[0]).toEqual({ n: 50 })
    })
  })

  describe('delete_category', () => {
    it('moves its expenses to Other, bumps their version, reports the count', async () => {
      const cat = await newCategory('Doomed')
      const e1 = await expenseIn(cat)
      const e2 = await expenseIn(cat)
      const rev = await revision(g.group_id)
      const res = await del(member, cat, rev)
      expect(res.status).toBe(200)
      expect(res.body).toEqual({
        category_id: cat,
        deleted: true,
        moved_count: '2',
        replayed: false,
        ledger_revision: String(BigInt(rev) + 1n),
      })
      const other = await otherCategory()
      const { rows } = await pool.query(
        `select id, category_id, version from public.expenses
          where id = any ($1) order by id`,
        [[e1, e2]],
      )
      expect(rows.map((r) => [r.category_id, r.version])).toEqual([
        [other, 2],
        [other, 2],
      ])
      const { rows: gone } = await pool.query(
        `select 1 from public.categories where id = $1`,
        [cat],
      )
      expect(gone).toHaveLength(0)
    })

    it('an unused category: moved_count 0', async () => {
      const cat = await newCategory('Unused')
      const res = await del(owner, cat, await revision(g.group_id))
      expect(res.body).toMatchObject({ moved_count: '0', deleted: true })
    })

    it('STALE_REVISION when anything changed since the confirmation', async () => {
      const cat = await newCategory('Stale')
      const confirmed = await revision(g.group_id)
      await expenseIn(cat) // a new expense after the "1 expense" confirm
      expectError(await del(owner, cat, confirmed), '22023', 'STALE_REVISION')
      expectError(await del(owner, cat, 'x'), '22023', 'INVALID_REVISION')
    })

    it('CATEGORY_NOT_FOUND for a predefined, foreign or unknown category', async () => {
      const other = await newGroup(stranger)
      const foreign = (
        (
          await rpc(stranger, 'create_category', {
            p_group_id: other.group_id,
            p_request_id: randomUUID(),
            p_name: 'Theirs',
            p_icon: 'bed',
          })
        ).body as CategoryResult
      ).category_id
      const rev = await revision(g.group_id)
      for (const id of [await otherCategory(), foreign, randomUUID()]) {
        expectError(await del(owner, id, rev), '22023', 'CATEGORY_NOT_FOUND')
      }
      expect(await revision(g.group_id)).toBe(rev)
    })

    it('NOT_A_MEMBER for a stranger', async () => {
      const cat = await newCategory('Mine')
      expectError(
        await del(stranger, cat, await revision(g.group_id)),
        '42501',
        'NOT_A_MEMBER',
      )
    })

    it('replays after the category is gone; another revision conflicts', async () => {
      const cat = await newCategory('Retry')
      const rev = await revision(g.group_id)
      const req = randomUUID()
      const first = await del(owner, cat, rev, { p_request_id: req })
      const again = await del(owner, cat, rev, { p_request_id: req })
      expect(again.body).toEqual({ ...(first.body as object), replayed: true })
      expectError(
        await del(owner, cat, '0', { p_request_id: req }),
        '23505',
        'IDEMPOTENCY_CONFLICT',
      )
    })

    it('an expense saved with the category while the delete holds the lock is refused after', async () => {
      const cat = await newCategory('Racing')
      const rev = await revision(g.group_id)
      const a = await userTransaction(owner)
      let aOpen = true
      let b: Awaited<ReturnType<typeof userTransaction>> | undefined
      try {
        b = await userTransaction(owner)
        await a.query(`select public.delete_category($1, $2, $3, $4)`, [
          g.group_id,
          randomUUID(),
          cat,
          rev,
        ])
        const save = b.save({
          p_group_id: g.group_id,
          p_request_id: randomUUID(),
          p_amount_minor: '100',
          p_currency: 'USD',
          p_payer_member_id: g.member_id,
          p_participant_ids: [g.member_id],
          p_occurred_on: today(),
          p_category_id: cat,
          p_description: 'Late',
        })
        save.catch(() => {})
        expect(await waitsOnAdvisoryLock(b.pid)).toBe(true)
        aOpen = false
        await a.done('commit')
        await expect(save).rejects.toThrow('CATEGORY_NOT_IN_GROUP')
      } finally {
        try {
          if (aOpen) await a.done('rollback')
        } finally {
          await b?.done('rollback')
        }
      }
    })
  })
})
