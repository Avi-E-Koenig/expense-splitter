import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { test as setup } from '@playwright/test'
import pg from 'pg'
import { assertLocalDbUrl } from '../test/db/local-url'
import { hasStack } from './support/auth'
import { seedFxSnapshots } from './support/db'
import {
  DASHBOARD_GUESTS,
  seededGuest,
  type DashboardGuests,
} from './support/guest'

/**
 * Runs before every browser project (playwright.config.ts: dependencies),
 * so the dashboard specs create no users while other specs run. In
 * particular #7's guest spec counts anonymous users and needs no one else
 * signing up meanwhile. The dashboard is read-only, so its specs share
 * these guests; the write specs get guests of their own (writers).
 *
 * Also adds an extreme group for the layout checks: maximum-length names
 * and the largest amount, written directly (no write RPC yet). Its date
 * sorts it last, so Trip to Japan stays first.
 */
setup('seed the dashboard guests', async () => {
  if (!hasStack) return
  const owner = await seededGuest()
  const stranger = await seededGuest()
  const extreme = await addExtremeGroup(owner.userId)
  const writers = []
  for (let i = 0; i < WRITERS; i++) writers.push(await seededGuest())
  const editors = []
  for (let i = 0; i < EDITORS; i++) editors.push(await seededGuest())
  const settlers = []
  for (let i = 0; i < SETTLERS; i++) settlers.push(await seededGuest())
  const splitters = []
  for (let i = 0; i < SPLITTERS; i++) splitters.push(await seededGuest())
  const fxers = []
  for (let i = 0; i < FXERS; i++) fxers.push(await seededGuest())
  const rebasers = []
  for (let i = 0; i < REBASERS; i++) rebasers.push(await seededGuest())
  const keyboard = []
  for (let i = 0; i < KEYBOARD; i++) keyboard.push(await seededGuest())
  await seedFxSnapshots()
  const guests: DashboardGuests = {
    owner: { ...owner, groups: { ...owner.groups, extreme } },
    stranger,
    writers,
    editors,
    settlers,
    splitters,
    fxers,
    rebasers,
    keyboard,
  }
  mkdirSync(dirname(DASHBOARD_GUESTS), { recursive: true })
  // Session cookies: readable by this user only. Written to a new file
  // created 0600 ('wx': never an existing one, whose mode could be
  // looser), then renamed over the old one, so the cookies never sit in
  // a file with other permissions.
  const temp = `${DASHBOARD_GUESTS}.${randomUUID()}.tmp`
  writeFileSync(temp, JSON.stringify(guests), { mode: 0o600, flag: 'wx' })
  renameSync(temp, DASHBOARD_GUESTS)
})

/**
 * One per test in dashboard-add-expense.spec.ts; the last (index 7) is
 * dashboard-perf.spec.ts's entry timing (#22).
 */
const WRITERS = 8
/** One per test in dashboard-edit.spec.ts (#11). */
const EDITORS = 8
/** One per test in dashboard-settle.spec.ts and dashboard-suggestions.spec.ts (the last). */
const SETTLERS = 4
/** One per test in dashboard-split.spec.ts. */
const SPLITTERS = 3
/** One per test in dashboard-fx.spec.ts (#12). */
const FXERS = 8
/** #20's currency-change spec: each test rebases its own guest's group. */
const REBASERS = 3
/** dashboard-keyboard.spec.ts (#22): one per engine, since it writes. */
const KEYBOARD = 3

const fill = (prefix: string, length: number) =>
  (prefix + ' ' + 'W'.repeat(length)).slice(0, length)

async function addExtremeGroup(userId: string): Promise<string> {
  const client = new pg.Client({
    connectionString: assertLocalDbUrl(process.env.DB_URL),
    connectionTimeoutMillis: 5_000,
    query_timeout: 10_000,
  })
  await client.connect()
  try {
    await client.query('begin')
    const { rows } = await client.query<{ id: string }>(
      `insert into public.groups
         (name, description, default_currency, owner_id, created_at)
       values ($1, $2, 'USD', $3, '2000-01-01')
       returning id`,
      [fill('Longest group name', 100), fill('Description', 500), userId],
    )
    const groupId = rows[0].id
    const { rows: members } = await client.query<{ id: string }>(
      `insert into public.members
         (group_id, user_id, display_name, avatar_color, sort_order)
       values ($1, $2, $3, '#6366F1', 0), ($1, null, $4, '#F59E0B', 1)
       returning id`,
      [groupId, userId, fill('You', 80), fill('Other', 80)],
    )
    // The largest amount an expense may hold, split unevenly in two.
    await client.query(
      `with e as (
         insert into public.expenses
           (group_id, payer_member_id, description, category_id,
            occurred_on, amount_minor, currency, fx_rate, fx_quote_ccy,
            fx_source, group_amount_minor, split_type)
         values ($1, $2, $4,
                 (select id from public.categories
                   where group_id is null and name = 'Other'),
                 date '2024-04-01', 999999999999999, 'USD', 1, 'USD', 'seed',
                 999999999999999, 'exact')
         returning id)
       insert into public.expense_splits
         (expense_id, group_id, member_id, share_minor, owed_minor)
       select e.id, $1, m.id, m.amount, m.amount
         from e, (values ($2::uuid, 499999999999999::bigint),
                         ($3::uuid, 500000000000000::bigint)) m(id, amount)`,
      [groupId, members[1].id, members[0].id, fill('Expense', 120)],
    )
    await client.query('commit')
    return groupId
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    await client.end()
  }
}
