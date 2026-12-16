import { readFileSync } from 'node:fs'
import type { ActivityItem } from '@/lib/dashboard/rows'
import { CATEGORY_ICONS } from '@/app/groups/_components/activity-list'
import {
  CATEGORY_ICON_LABELS,
  CATEGORY_LIMIT,
  categoryNameError,
  categoryOutcomeOfError,
  expensesByCategory,
} from './categories'
import { CATEGORY_REFUSALS, settlesRequest } from './manage'

const MIGRATION = 'supabase/migrations/20261215200007_category_writes.sql'

describe('categoryNameError', () => {
  it('needs a name', () => {
    expect(categoryNameError('')).toBe('Enter a name.')
    expect(categoryNameError(' \t\n ')).toBe('Enter a name.')
  })

  it('counts the NFC, trimmed form in code points, as the RPC stores it', () => {
    expect(categoryNameError('a'.repeat(40))).toBeUndefined()
    expect(categoryNameError(`  ${'a'.repeat(40)}  `)).toBeUndefined()
    expect(categoryNameError('a'.repeat(41))).toBe(
      'Keep the name to 40 characters.',
    )
    // Two UTF-16 units each, one character for Postgres' char_length.
    expect(categoryNameError('😀'.repeat(40))).toBeUndefined()
    expect(categoryNameError('😀'.repeat(41))).toBeDefined()
    // e + combining acute: two code points, one once composed.
    expect(categoryNameError('é'.repeat(40))).toBeUndefined()
    // U+0958 decomposes under NFC: two code points each.
    expect(categoryNameError('क़'.repeat(21))).toBeDefined()
  })
})

describe('expensesByCategory', () => {
  const expense = (name: string) =>
    ({ kind: 'expense', category: { name, icon: 'car' } }) as ActivityItem
  const payment = { kind: 'settlement' } as ActivityItem

  it('counts expenses by category name, not payments', () => {
    const counts = expensesByCategory([
      expense('Taxi'),
      expense('Taxi'),
      expense('Other'),
      payment,
    ])
    expect(counts.get('Taxi')).toBe(2)
    expect(counts.get('Other')).toBe(1)
    expect(counts.get('Gear')).toBeUndefined()
  })
})

describe('categoryOutcomeOfError', () => {
  it.each([
    ['NAME_INVALID', 'name'],
    ['DUPLICATE_NAME', 'name'],
    ['ICON_INVALID', 'icon'],
  ])('%s is about the %s field', (code, field) => {
    const outcome = categoryOutcomeOfError({ message: code }, 400)
    expect(outcome).toMatchObject({ status: 'rejected', code, field })
  })

  it('says a duplicate is a category, not a member', () => {
    const outcome = categoryOutcomeOfError({ message: 'DUPLICATE_NAME' }, 400)
    expect(outcome).toMatchObject({
      message: 'This group already has a category with that name.',
    })
  })

  it('maps the limit (P0001, HTTP 400) to a form message', () => {
    expect(
      categoryOutcomeOfError({ message: 'CATEGORY_LIMIT', code: 'P0001' }, 400),
    ).toEqual({
      status: 'rejected',
      code: 'CATEGORY_LIMIT',
      message: `This group has ${CATEGORY_LIMIT} custom categories, the most allowed. Delete one first.`,
    })
  })

  it('a category already gone asks for a reload', () => {
    expect(
      categoryOutcomeOfError({ message: 'CATEGORY_NOT_FOUND' }, 400),
    ).toMatchObject({ status: 'rejected', code: 'CATEGORY_NOT_FOUND' })
  })

  it('falls back to the shared messages, and to unknown on no answer', () => {
    expect(
      categoryOutcomeOfError({ message: 'STALE_REVISION' }, 400),
    ).toMatchObject({ status: 'rejected', code: 'STALE_REVISION' })
    expect(categoryOutcomeOfError({ message: 'CATEGORY_LIMIT' }, 0)).toEqual({
      status: 'unknown',
    })
    expect(categoryOutcomeOfError({ message: 'CATEGORY_LIMIT' }, 503)).toEqual({
      status: 'unknown',
    })
  })

  it('every category refusal settles its request', () => {
    for (const code of CATEGORY_REFUSALS) {
      const outcome = categoryOutcomeOfError({ message: code }, 400)
      expect(outcome.status).toBe('rejected')
      expect(settlesRequest(outcome)).toBe(true)
    }
  })

  it('allows exactly the codes the category RPCs raise, less NOT_AUTHENTICATED', () => {
    const sql = readFileSync(MIGRATION, 'utf8')
    const raised = new Set(
      [...sql.matchAll(/raise exception '([A-Z_]+)'/g)].map((m) => m[1]!),
    )
    raised.delete('NOT_AUTHENTICATED')
    // Raised by the helpers the RPCs call: clean_name (the name),
    // authorize_group (a removed member) and group_receipt (one request
    // id, other arguments).
    raised.add('NAME_INVALID')
    raised.add('NOT_A_MEMBER')
    raised.add('IDEMPOTENCY_CONFLICT')
    expect([...CATEGORY_REFUSALS].sort()).toEqual([...raised].sort())
  })
})

describe('CATEGORY_ICON_LABELS', () => {
  it('names exactly the icons the rows render and the RPC accepts, in order', () => {
    const sql = readFileSync(MIGRATION, 'utf8')
    const body = /category_icons\(\)[\s\S]*?array\[([^\]]*)\]/.exec(sql)![1]!
    const accepted = [...body.matchAll(/'([a-z-]+)'/g)].map((m) => m[1])
    const labelled = CATEGORY_ICON_LABELS.map((i) => i.name)
    expect(labelled).toEqual(accepted)
    expect(new Set(labelled)).toEqual(new Set(CATEGORY_ICONS.keys()))
  })
})
