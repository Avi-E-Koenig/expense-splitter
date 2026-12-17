import pg from 'pg'
import { assertLocalDbUrl } from '../../test/db/local-url'

/**
 * One query on the local stack's database. DB_URL comes from `supabase
 * status` (CI's stack job exports it); anything but a local stack is
 * refused before connecting (test/db/local-url.ts).
 */
async function query<T extends pg.QueryResultRow>(
  sql: string,
  args: unknown[],
) {
  const client = new pg.Client({
    connectionString: assertLocalDbUrl(process.env.DB_URL),
    connectionTimeoutMillis: 5_000,
    query_timeout: 10_000,
  })
  await client.connect()
  try {
    return (await client.query<T>(sql, args)).rows
  } finally {
    await client.end()
  }
}

/** How many groups and seed markers one user has: scoped, so parallel specs can't skew it. */
export async function seedRowsOf(userId: string) {
  const [row] = await query<{ groups: number; seeds: number }>(
    `select
       (select count(*)::int from public.groups where owner_id = $1) as groups,
       (select count(*)::int from public.guest_seeds where user_id = $1) as seeds`,
    [userId],
  )
  return row
}

/**
 * Links `userId` to a member row of `groupId` that has no account yet, so
 * a second user joins someone else's group (there's no invite flow).
 * Returns that member's name.
 */
export async function joinAsMember(groupId: string, userId: string) {
  const [row] = await query<{ name: string }>(
    `update public.members set user_id = $2
      where id = (select id from public.members
                   where group_id = $1 and user_id is null
                     and removed_at is null
                   order by sort_order limit 1)
      returning display_name as name`,
    [groupId, userId],
  )
  if (!row) throw new Error('no member without an account to link')
  return row.name
}

/**
 * Market snapshots for the multi-currency specs (#12, docs/fx.md §8),
 * written as the refresher would (the tables have no API write grant).
 * Legs are 1 USD = rate X; every group these specs use is in USD.
 *
 * - fresh (a minute old): JPY 160 (1 JPY = 0.00625 USD), EUR 0.8 (1.25),
 *   KRW 1250 (0.0008);
 * - stale (5 days old, so past its next update and the grace): GBP 0.8
 *   (1.25), held by no newer snapshot, so the pair falls back to it;
 * - CHF in neither: no market rate.
 *
 * Every run writes new ones (provider times are unique); fx_pair serves
 * the newest holding both legs, so reruns read these values again.
 */
export async function seedFxSnapshots() {
  await query(
    `with stale as (
       insert into public.fx_snapshots (provider_updated_at, next_update_at)
       values (clock_timestamp() - interval '5 days',
               clock_timestamp() - interval '4 days')
       returning id),
     fresh as (
       insert into public.fx_snapshots (provider_updated_at, next_update_at)
       values (clock_timestamp() - interval '1 minute',
               clock_timestamp() + interval '23 hours 59 minutes')
       returning id)
     insert into public.fx_snapshot_rates (snapshot_id, quote, rate)
     select id, 'GBP', 0.8 from stale
     union all select id, q, r from fresh,
       (values ('JPY', 160::numeric), ('EUR', 0.8), ('KRW', 1250),
               ('CAD', 1.25)) v(q, r)`,
    [],
  )
}

/**
 * The cache refreshing between a form's preview and its save (story 73):
 * a snapshot one second newer than the newest one holding `quote`, with
 * the rate (per USD) moved between `a` and `b`. Relative to what is
 * served, not to the clock, so a retry or a quick rerun (whose setup
 * snapshot may be older than this one) still sees a change. One quote per
 * test: two tests toggling the same one in parallel could cancel out.
 */
export async function refreshRate(quote: string, a: string, b: string) {
  // One second past the newest live snapshot of ANY quote: provider times
  // are unique, and another test may be refreshing its own quote now (a
  // clash retries on the next second).
  for (let attempt = 0; ; attempt++) {
    try {
      await query(
        `with last as (
           select r.rate
             from public.fx_snapshots s
             join public.fx_snapshot_rates r
               on r.snapshot_id = s.id and r.quote = $1
            where not s.quarantined
            order by s.provider_updated_at desc
            limit 1),
         newest as (
           select max(provider_updated_at) as at
             from public.fx_snapshots where not quarantined),
         s as (
           insert into public.fx_snapshots (provider_updated_at, next_update_at)
           select at + interval '1 second', at + interval '1 day 1 second'
             from newest
           returning id)
         insert into public.fx_snapshot_rates (snapshot_id, quote, rate)
         select s.id, $1, case when last.rate = $2::numeric then $3::numeric
                               else $2::numeric end
           from s, last`,
        [quote, a, b],
      )
      return
    } catch (error) {
      const unique = (error as { code?: string }).code === '23505'
      if (!unique || attempt >= 4) throw error
    }
  }
}

/** KRW between 1250 (1 KRW = 0.0008 USD) and 1000 (0.001). */
export const refreshKrw = () => refreshRate('KRW', '1000', '1250')

/** CAD between 1.25 (1 CAD = 0.8 USD) and 1.6 (0.625). */
export const refreshCad = () => refreshRate('CAD', '1.6', '1.25')

/**
 * Another write landing between a preview and its confirm (#20): bump the
 * group's ledger revision as any ledger write would, so the confirm's
 * expected revision is stale.
 */
export async function bumpRevision(groupId: string) {
  await query(
    'update public.groups set ledger_revision = ledger_revision + 1 where id = $1',
    [groupId],
  )
}

/** Expenses in addPagedGroup's group (and two settlements). */
export const PAGED_EXPENSES = 64

/** "Paged 01" … "Paged 64": zero-padded, so no name contains another. */
export const pagedName = (i: number) => `Paged ${String(i).padStart(2, '0')}`

/**
 * A group with more activity than one page (#166), written directly:
 * "Paged 64" newest (2024-03-04) down to "Paged 01" (2024-01-01), one a
 * day, each $10.00 + 2i cents split equally between you and Robin. You
 * pay the even ones (Food & Drink), Robin the odd ones (Transport). Two
 * settlements on 2024-01-10 and 2024-01-11: Robin paid you $0.30, you paid
 * Robin $0.20. Your net over the whole ledger: +$0.22 (the expenses alone
 * +$0.32); any part of it gives another figure.
 */
export async function addPagedGroup(userId: string, name: string) {
  const client = new pg.Client({
    connectionString: assertLocalDbUrl(process.env.DB_URL),
    connectionTimeoutMillis: 5_000,
    query_timeout: 10_000,
  })
  await client.connect()
  try {
    await client.query('begin')
    const { rows } = await client.query<{ id: string }>(
      `insert into public.groups (name, default_currency, owner_id)
       values ($1, 'USD', $2) returning id`,
      [name, userId],
    )
    const groupId = rows[0]!.id
    const { rows: members } = await client.query<{ id: string }>(
      `insert into public.members
         (group_id, user_id, display_name, avatar_color, sort_order)
       values ($1, $2, 'You', '#6366F1', 0), ($1, null, 'Robin', '#F59E0B', 1)
       returning id`,
      [groupId, userId],
    )
    const [you, robin] = [members[0]!.id, members[1]!.id]
    await client.query(
      `with e as (
         insert into public.expenses
           (group_id, payer_member_id, description, category_id,
            occurred_on, amount_minor, currency, fx_rate, fx_quote_ccy,
            fx_source, group_amount_minor, split_type)
         select $1, case when i % 2 = 0 then $2::uuid else $3::uuid end,
                'Paged ' || lpad(i::text, 2, '0'),
                (select id from public.categories where group_id is null
                   and name = case when i % 2 = 0 then 'Food & Drink'
                                   else 'Transport' end),
                date '2023-12-31' + i, 1000 + 2 * i, 'USD', 1, 'USD', 'seed',
                1000 + 2 * i, 'equal'
           from generate_series(1, $4::int) i
         returning id, amount_minor)
       insert into public.expense_splits
         (expense_id, group_id, member_id, share_minor, owed_minor)
       select e.id, $1, m.id, e.amount_minor / 2, e.amount_minor / 2
         from e cross join (values ($2::uuid), ($3::uuid)) m(id)`,
      [groupId, you, robin, PAGED_EXPENSES],
    )
    await client.query(
      `insert into public.settlements
         (group_id, from_member, to_member, amount_minor, currency, fx_rate,
          fx_quote_ccy, fx_source, group_amount_minor, occurred_on, note)
       values ($1, $3, $2, 30, 'USD', 1, 'USD', 'seed', 30, '2024-01-10',
               'Paged settlement in'),
              ($1, $2, $3, 20, 'USD', 1, 'USD', 'seed', 20, '2024-01-11',
               'Paged settlement out')`,
      [groupId, you, robin],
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

/**
 * Someone else's expense in an addPagedGroup group, written directly (as
 * another member's write would land): $1.00 that Robin paid for Robin
 * alone, so no balance moves. Bumps the ledger revision as a write does.
 */
export async function addOtherExpense(
  groupId: string,
  description: string,
  occurredOn: string,
  /** 'shared': $20.00 Robin paid for both, so you owe $10.00 more. */
  kind: 'own' | 'shared' = 'own',
) {
  if (kind === 'shared')
    return addSharedExpense(groupId, description, occurredOn)
  await query(
    `with robin as (
       select id from public.members where group_id = $1 and user_id is null),
     e as (
       insert into public.expenses
         (group_id, payer_member_id, description, category_id, occurred_on,
          amount_minor, currency, fx_rate, fx_quote_ccy, fx_source,
          group_amount_minor, split_type)
       select $1, robin.id, $2,
              (select id from public.categories where group_id is null
                 and name = 'Other'),
              $3::date, 100, 'USD', 1, 'USD', 'seed', 100, 'equal'
         from robin
       returning id, payer_member_id)
     insert into public.expense_splits
       (expense_id, group_id, member_id, share_minor, owed_minor)
     select e.id, $1, e.payer_member_id, 100, 100 from e`,
    [groupId, description, occurredOn],
  )
  await bumpRevision(groupId)
}

async function addSharedExpense(
  groupId: string,
  description: string,
  occurredOn: string,
) {
  await query(
    `with robin as (
       select id from public.members where group_id = $1 and user_id is null),
     e as (
       insert into public.expenses
         (group_id, payer_member_id, description, category_id, occurred_on,
          amount_minor, currency, fx_rate, fx_quote_ccy, fx_source,
          group_amount_minor, split_type)
       select $1, robin.id, $2,
              (select id from public.categories where group_id is null
                 and name = 'Other'),
              $3::date, 2000, 'USD', 1, 'USD', 'seed', 2000, 'equal'
         from robin
       returning id)
     insert into public.expense_splits
       (expense_id, group_id, member_id, share_minor, owed_minor)
     select e.id, $1, m.id, 1000, 1000
       from e cross join public.members m where m.group_id = $1`,
    [groupId, description, occurredOn],
  )
  await bumpRevision(groupId)
}
