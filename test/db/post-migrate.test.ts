// supabase/checks/post-migrate.sql, the read-only check db-push.sh runs
// after every hosted migration: it passes on a correctly migrated stack,
// and it fails when what it guards is broken (each break is made inside a
// transaction that is rolled back).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { pool } from './pool'

// The refresher's functions as the migration defines them (#12 step 2),
// as CREATE OR REPLACE, for the break cases that edit their bodies.
const refresher = readFileSync(
  fileURLToPath(
    new URL(
      '../../supabase/migrations/20261216100000_fx_refresher.sql',
      import.meta.url,
    ),
  ),
  'utf8',
)
function definition(name: string): string {
  const match = new RegExp(
    `^create function public\\.${name}\\([\\s\\S]*?^\\$\\$;$`,
    'm',
  ).exec(refresher)
  if (!match) throw new Error(`no ${name} in the migration`)
  return match[0].replace(/^create function/, 'create or replace function')
}
// The same for #12 step 3's write RPCs and helpers.
const writes = readFileSync(
  fileURLToPath(
    new URL(
      '../../supabase/migrations/20261216120000_fx_write_rpcs.sql',
      import.meta.url,
    ),
  ),
  'utf8',
)
function writesDefinition(qualified: string): string {
  const match = new RegExp(
    `^create function ${qualified.replace('.', '\\.')}\\([\\s\\S]*?^\\$\\$;$`,
    'm',
  ).exec(writes)
  if (!match) throw new Error(`no ${qualified} in the migration`)
  return match[0].replace(/^create function/, 'create or replace function')
}
const SAVE = writesDefinition('public.save_expense')
const SETTLE = writesDefinition('public.record_settlement')
// #173 replaced update_expense (the reviewed epoch): break the live body.
const epochMigration = readFileSync(
  fileURLToPath(
    new URL(
      '../../supabase/migrations/20261217130000_update_expense_expected_epoch.sql',
      import.meta.url,
    ),
  ),
  'utf8',
)
const rebaseMigration = readFileSync(
  fileURLToPath(
    new URL(
      '../../supabase/migrations/20261217100000_currency_rebase.sql',
      import.meta.url,
    ),
  ),
  'utf8',
)
const UPDATE = (() => {
  const match =
    /^create function public\.update_expense\([\s\S]*?^\$\$;$/m.exec(
      epochMigration,
    )
  if (!match) throw new Error('no public.update_expense in the #173 migration')
  return match[0].replace(/^create function/, 'create or replace function')
})()
const PLAN = (() => {
  const match = /^create function public\.rebase_plan\([\s\S]*?^\$\$;$/m.exec(
    rebaseMigration,
  )
  if (!match) throw new Error('no public.rebase_plan in the #20 migration')
  return match[0].replace(/^create function/, 'create or replace function')
})()
// #117's leave_group, as CREATE OR REPLACE, for the break cases.
const LEAVE = (() => {
  const source = readFileSync(
    fileURLToPath(
      new URL(
        '../../supabase/migrations/20261217120000_leave_group.sql',
        import.meta.url,
      ),
    ),
    'utf8',
  )
  const match = /^create function public\.leave_group\([\s\S]*?^\$\$;$/m.exec(
    source,
  )
  if (!match) throw new Error('no public.leave_group in the #117 migration')
  return match[0].replace(/^create function/, 'create or replace function')
})()
const RATE_STATUS = writesDefinition('money.fx_rate_status')
const MAX_ORIGINAL = writesDefinition('money.max_original')
const CLAIM = definition('fx_claim_refresh')
const FAIL = definition('fx_record_failure')
const APPLY = definition('fx_apply_snapshot')

const file = readFileSync(
  fileURLToPath(
    new URL('../../supabase/checks/post-migrate.sql', import.meta.url),
  ),
  'utf8',
)

describe('post-migrate checks', () => {
  it('pass on the migrated stack and print one OK line', async () => {
    // Several statements: pg sends them as one simple query.
    const results = (await pool.query(file)) as unknown as {
      command: string
      rows: { result?: string }[]
    }[]
    // The last SELECT is the OK line (the smoke's set_config calls are
    // SELECTs too).
    const select = results.filter((r) => r.command === 'SELECT').at(-1)
    expect(select?.rows).toEqual([{ result: 'post-migrate checks: OK' }])
  })

  // The file without its own begin/rollback, to run inside a transaction
  // that first breaks something.
  const body = file
    .replace(/^begin read only;$/m, '')
    .replace(/^rollback;$/m, '')

  it.each([
    [
      'a grant to anon',
      'grant execute on function money.convert(bigint, numeric, numeric, text, text) to anon',
      /anon has a privilege/,
    ],
    [
      'type usage for public',
      'grant usage on type money.allocation_part to public',
      /public has a privilege/,
    ],
    [
      'a volatile function',
      'alter function money.minor_units(text) volatile',
      /not immutable/,
    ],
    [
      'a missing function',
      'drop function money.require_integer(numeric) cascade',
      /functions are/,
    ],
    [
      'convert returning NULL',
      `create or replace function money.convert(
         amount_minor bigint, rate_num numeric, rate_den numeric,
         from_currency text, to_currency text)
       returns bigint language sql immutable security invoker
       set search_path = '' as $$ select null::bigint $$`,
      /half-even/,
    ],
    [
      'round() instead of half-even',
      `create or replace function money.round_half_even(num numeric, den numeric)
       returns numeric language sql immutable security invoker
       set search_path = '' as $$ select round(num / den) $$`,
      /half-even/,
    ],
    // #7: ledger tables, RLS, view, seed.
    [
      'RLS off',
      'alter table public.expenses disable row level security',
      /RLS off: expenses/,
    ],
    [
      'a write grant',
      'grant insert on public.settlements to authenticated',
      /authenticated has INSERT on settlements/,
    ],
    [
      'a column-level write grant',
      'grant update (description) on public.expenses to authenticated',
      /column-level UPDATE on expenses/,
    ],
    [
      'a read grant to anon',
      'grant select on public.groups to anon',
      /anon can read groups/,
    ],
    [
      'members.email readable',
      'grant select (email) on public.members to authenticated',
      /column grants/,
    ],
    [
      'a policy loosened to USING (true)',
      `drop policy expenses_select on public.expenses;
       create policy expenses_select on public.expenses
         for select to authenticated using (true)`,
      /unexpected policies/,
    ],
    [
      'an extra write policy',
      `create policy x on public.groups for insert to authenticated
       with check (true)`,
      /unexpected policies/,
    ],
    [
      'a policy for anon',
      'alter policy categories_select on public.categories to anon',
      /unexpected policies/,
    ],
    [
      'a missing policy',
      'drop policy settlements_select on public.settlements',
      /unexpected policies/,
    ],
    [
      'a policy on guest_seeds',
      `create policy x on public.guest_seeds for select to authenticated
       using (user_id = auth.uid())`,
      /unexpected policies/,
    ],
    [
      'a security definer view',
      'alter view public.group_balances set (security_invoker = false)',
      /security_invoker/,
    ],
    [
      'a split-sum check run immediately',
      `drop trigger expense_splits_sum on public.expense_splits;
       create constraint trigger expense_splits_sum
         after insert or update or delete on public.expense_splits
         for each row execute function public.check_expense_split_sums()`,
      /triggers differ/,
    ],
    [
      'a missing identity trigger',
      'drop trigger expense_splits_identity on public.expense_splits',
      /triggers differ/,
    ],
    [
      'an identity trigger guarding fewer columns',
      `drop trigger categories_identity on public.categories;
       create trigger categories_identity before update on public.categories
         for each row execute function public.forbid_identity_change('id')`,
      /triggers differ/,
    ],
    [
      'a disabled trigger',
      'alter table public.categories disable trigger categories_reassign',
      /triggers not enabled/,
    ],
    [
      'seed_guest for anon',
      'grant execute on function public.seed_guest() to anon',
      /definer\/EXECUTE wrong/,
    ],
    [
      'a trigger function callable by authenticated',
      'grant execute on function public.forbid_identity_change() to authenticated',
      /definer\/EXECUTE wrong/,
    ],
    [
      'seed_guest without a pinned search_path',
      'alter function public.seed_guest() reset search_path',
      /search_path not pinned/,
    ],
    [
      'seed schema reachable',
      'grant usage on schema seed to authenticated',
      /can reach the seed schema/,
    ],
    [
      'sample data readable',
      'grant select on seed.sample_data to service_role',
      /service_role can reach the seed schema/,
    ],
    [
      'sample data owned by another role',
      `create role post_migrate_test_owner;
       grant post_migrate_test_owner to current_user;
       grant create on schema seed to post_migrate_test_owner;
       alter table seed.sample_data owner to post_migrate_test_owner`,
      /sample_data not owned/,
    ],
    [
      'is_group_member answering true for anyone',
      `create or replace function public.is_group_member(target_group uuid)
       returns boolean language sql stable security definer
       set search_path = '' as $$ select true $$`,
      /a stranger is a member/,
    ],
    [
      'a membership check that ignores the user',
      `create or replace function public.is_group_member(target_group uuid)
       returns boolean language sql stable security definer
       set search_path = '' as $$
         select exists (select 1 from public.groups g where g.id = target_group
                        and target_group <> current_setting('post_migrate.group')::uuid)
       $$;
       -- Two groups, so one is readable besides the one the smoke asks
       -- about (a fresh CI database has none).
       insert into auth.users (id, is_anonymous)
         values ('00000000-0000-4000-8000-00000000beef', true);
       select set_config('request.jwt.claims',
         '{"sub": "00000000-0000-4000-8000-00000000beef", "is_anonymous": true}',
         true);
       select public.seed_guest()`,
      /a stranger can read/,
    ],
    [
      'a group that does not net to zero',
      // Self-contained (a fresh CI database has no ledger rows yet): seed
      // a throwaway guest inside the rolled-back transaction, then skew
      // one expense's converted amount (a settlement can't unbalance a
      // group: it moves the same amount both ways). The split-sum trigger
      // would catch it at commit, which this transaction never reaches.
      `insert into auth.users (id, is_anonymous)
         values ('00000000-0000-4000-8000-00000000c0de', true);
       select set_config('request.jwt.claims',
         '{"sub": "00000000-0000-4000-8000-00000000c0de", "is_anonymous": true}',
         true);
       select public.seed_guest();
       update public.expenses set group_amount_minor = group_amount_minor + 1
        where id = (select e.id from public.expenses e
                      join public.groups g on g.id = e.group_id
                     where g.owner_id = '00000000-0000-4000-8000-00000000c0de'
                     limit 1)`,
      /not netting to zero/,
    ],
    // #8: the ledger write contract, save_expense, get_group_snapshot.
    [
      'save_expense for anon',
      'grant execute on function public.save_expense(uuid, uuid, text, text, uuid, uuid[], date, uuid, text, text, text, text[], text) to anon',
      /definer\/EXECUTE wrong/,
    ],
    [
      'a STABLE group lock (it could be skipped or cached)',
      'alter function public.lock_group_ledger(uuid) stable',
      /volatility or security mode changed/,
    ],
    [
      'the group lock callable by authenticated',
      'grant execute on function public.lock_group_ledger(uuid) to authenticated',
      /definer\/EXECUTE wrong/,
    ],
    [
      'a snapshot that bypasses RLS',
      'alter function public.get_group_snapshot(uuid) security definer',
      /definer\/EXECUTE wrong/,
    ],
    [
      'receipts readable',
      'grant select on public.ledger_receipts to authenticated',
      /column grants are wrong/,
    ],
    [
      'a policy on ledger_receipts',
      `create policy x on public.ledger_receipts for select to authenticated
       using (true)`,
      /unexpected policies/,
    ],
    [
      'an old save_expense overload left behind',
      `create function public.save_expense(p_group_id uuid) returns jsonb
       language sql security invoker set search_path = '' as $$ select null::jsonb $$;
       revoke all on function public.save_expense(uuid) from public, anon, authenticated, service_role`,
      /overloads/,
    ],
    [
      'a receipt key widened to the operation',
      `alter table public.ledger_receipts drop constraint ledger_receipts_pkey;
       alter table public.ledger_receipts add primary key (group_id, request_id, operation)`,
      /primary key changed/,
    ],
    [
      'save_expense accepting a stranger',
      `create or replace function public.save_expense(
         p_group_id uuid, p_request_id uuid, p_amount_minor text, p_currency text,
         p_payer_member_id uuid, p_participant_ids uuid[], p_occurred_on date,
         p_category_id uuid, p_description text, p_notes text default null,
         p_split_type text default 'equal', p_split_values text[] default null,
         p_manual_rate text default null)
       returns jsonb language sql volatile security definer
       set search_path = '' as $$ select '{}'::jsonb $$`,
      /accepted a stranger/,
    ],
    [
      "a snapshot of a stranger's group",
      `create or replace function public.get_group_snapshot(p_group_id uuid)
       returns jsonb language sql stable security invoker
       set search_path = '' as $$
         -- 'capabilities', jsonb_build_object('ledger_edit', true,
         -- 'split_types', jsonb_build_array('equal', 'exact', 'percentage', 'shares'))
         -- 'version', e.version  'input_value', s.input_value::text
         -- 'account_deleted', m.account_deleted_at is not null
         -- 'invite_pending', m.invite_pending
         select '{}'::jsonb $$`,
      /stranger got a group snapshot/,
    ],
    [
      'a group list that bypasses RLS',
      'alter function public.get_group_list() security definer',
      /definer\/EXECUTE wrong/,
    ],
    [
      "a group list showing a stranger's groups",
      `create or replace function public.get_group_list()
       returns jsonb language sql stable security invoker
       set search_path = '' as $$
         -- 'account_deleted', m.account_deleted_at is not null
         -- 'invite_pending', m.invite_pending
         select '[{}]'::jsonb $$`,
      /stranger got a group list/,
    ],
    // #9: record_settlement.
    [
      'record_settlement for anon',
      'grant execute on function public.record_settlement(uuid, uuid, uuid, uuid, text, text, date, text, text) to anon',
      /definer\/EXECUTE wrong/,
    ],
    [
      'record_settlement as an invoker',
      'alter function public.record_settlement(uuid, uuid, uuid, uuid, text, text, date, text, text) security invoker',
      /definer\/EXECUTE wrong/,
    ],
    [
      'a STABLE record_settlement',
      'alter function public.record_settlement(uuid, uuid, uuid, uuid, text, text, date, text, text) stable',
      /volatility or security mode changed/,
    ],
    [
      'an old record_settlement overload left behind',
      `create function public.record_settlement(p_group_id uuid) returns jsonb
       language sql security invoker set search_path = '' as $$ select null::jsonb $$;
       revoke all on function public.record_settlement(uuid) from public, anon, authenticated, service_role`,
      /overloads/,
    ],
    [
      'record_settlement accepting a stranger',
      `create or replace function public.record_settlement(
         p_group_id uuid, p_request_id uuid, p_from_member uuid,
         p_to_member uuid, p_amount_minor text, p_currency text,
         p_occurred_on date, p_note text default null,
         p_manual_rate text default null)
       returns jsonb language sql volatile security definer
       set search_path = '' as $$ select '{}'::jsonb $$`,
      /record_settlement accepted a stranger/,
    ],
    // #16: group and member writes.
    [
      'actor_receipts readable',
      'grant select on public.actor_receipts to authenticated',
      /column grants are wrong/,
    ],
    [
      'actor_receipts with RLS off',
      'alter table public.actor_receipts disable row level security',
      /RLS off/,
    ],
    [
      'add_member for anon',
      'grant execute on function public.add_member(uuid, uuid, text, text, text) to anon',
      /definer\/EXECUTE wrong/,
    ],
    [
      'a group-write helper callable by authenticated',
      'grant execute on function public.authorize_group(uuid, uuid, boolean) to authenticated',
      /definer\/EXECUTE wrong/,
    ],
    [
      'a STABLE delete_group',
      'alter function public.delete_group(uuid, uuid, text) stable',
      /group writes: volatility/,
    ],
    [
      'an old add_member overload left behind',
      `create function public.add_member(p_group_id uuid) returns jsonb
       language sql volatile security invoker set search_path = '' as $$ select null::jsonb $$;
       revoke all on function public.add_member(uuid) from public, anon, authenticated, service_role`,
      /group writes: .* overloads/,
    ],
    [
      'actor_receipts cascading from groups',
      `alter table public.actor_receipts add column group_id uuid
         references public.groups (id) on delete cascade`,
      /actor_receipts references groups/,
    ],
    [
      'seed_guest back on its own lock',
      `create or replace function public.seed_guest()
       returns table (group_id uuid, sample_id text) language plpgsql volatile
       security definer set search_path = '' as $$ begin
         perform pg_advisory_xact_lock(1); return; end $$`,
      /seed_guest is not on the owned-groups lock/,
    ],
    [
      'remove_member accepting a stranger',
      `create or replace function public.remove_member(
         p_group_id uuid, p_request_id uuid, p_member_id uuid)
       returns jsonb language sql volatile security definer
       set search_path = '' as $$ 
         -- removed_at = now(), email = null
         select '{}'::jsonb $$`,
      /a group write accepted a stranger/,
    ],
    // #71: text is trimmed with trim_ws, never btrim.
    [
      'save_expense back on btrim',
      `create or replace function public.save_expense(
         p_group_id uuid, p_request_id uuid, p_amount_minor text, p_currency text,
         p_payer_member_id uuid, p_participant_ids uuid[], p_occurred_on date,
         p_category_id uuid, p_description text, p_notes text default null,
         p_split_type text default 'equal', p_split_values text[] default null,
         p_manual_rate text default null)
       returns jsonb language plpgsql volatile security definer
       set search_path = '' as $$ begin
         if btrim(p_description) = '' then return null; end if;
         raise exception 'NOT_A_MEMBER' using errcode = '42501';
       end $$`,
      /btrim is back in public.save_expense/,
    ],
    [
      'clean_name back on btrim',
      `create or replace function public.clean_name(name text, max_len integer)
       returns text language plpgsql immutable security invoker
       set search_path = '' as $$ begin return btrim(name); end $$`,
      /btrim is back in public.clean_name/,
    ],
    // #28: deleting an account.
    [
      'groups.owner_id cascading (a missed transfer would delete groups)',
      `alter table public.groups drop constraint groups_owner_id_fkey,
         add constraint groups_owner_id_fkey foreign key (owner_id)
           references auth.users (id) on delete cascade`,
      /auth.users foreign keys differ/,
    ],
    [
      'members.user_id back to RESTRICT',
      `alter table public.members drop constraint members_user_id_fkey,
         add constraint members_user_id_fkey foreign key (user_id)
           references auth.users (id)`,
      /auth.users foreign keys differ/,
    ],
    [
      'account_deleted_at unreadable',
      'revoke select (account_deleted_at) on public.members from authenticated',
      // Caught by the members grant check (#119) before #28's own block.
      /members column grants are wrong: account_deleted_at/,
    ],
    [
      'a group list without account_deleted',
      `create or replace function public.get_group_list()
       returns jsonb language sql stable security invoker
       set search_path = '' as $$ select '[]'::jsonb $$`,
      /account_deleted_at not readable or not in the snapshot\/list/,
    ],
    [
      'an anonymous amr counting as a sign-in',
      `create or replace function public.account_deletion_fresh()
       returns boolean language sql stable set search_path = ''
       as $$ select true $$`,
      /the sign-in methods changed/,
    ],
    [
      'the deletion marker readable',
      'grant select on public.account_deletions to authenticated',
      /account_deletions column grants are wrong/,
    ],
    [
      'delete_account_data for anon',
      'grant execute on function public.delete_account_data(text) to anon',
      /definer\/EXECUTE wrong/,
    ],
    // #19: members by email.
    [
      'set_member_email for anon',
      'grant execute on function public.set_member_email(uuid, uuid, uuid, text) to anon',
      /definer\/EXECUTE wrong/,
    ],
    [
      'claim_member_links for anon',
      'grant execute on function public.claim_member_links() to anon',
      /definer\/EXECUTE wrong/,
    ],
    [
      'the normalizer callable by authenticated',
      'grant execute on function public.normalize_member_email(text) to authenticated',
      /definer\/EXECUTE wrong/,
    ],
    [
      'the old 4-argument add_member back',
      `create function public.add_member(uuid, uuid, text, text) returns jsonb
       language sql volatile security invoker set search_path = '' as $$ select null::jsonb $$;
       revoke all on function public.add_member(uuid, uuid, text, text) from public, anon, authenticated, service_role`,
      /overloads/,
    ],
    [
      'lower() instead of the A-Z translate',
      `create or replace function public.normalize_member_email(input text)
       returns text language sql immutable set search_path = '' as $$
         select lower(public.trim_ws(input)) $$`,
      /no longer folds with the A-Z translate/,
    ],
    [
      'set_member_email reading auth.users',
      `create or replace function public.set_member_email(
         p_group_id uuid, p_request_id uuid, p_member_id uuid, p_email text)
       returns jsonb language plpgsql volatile security definer set search_path = ''
       as $$ begin perform 1 from auth.users u where u.email = p_email; return null; end $$`,
      /auth.users read in an owner write/,
    ],
    [
      'the claim without the deletion marker',
      `create or replace function public.claim_member_links()
       returns jsonb language plpgsql volatile security definer set search_path = ''
       as $$ begin perform public.lock_owned_groups(auth.uid());
         perform 1 from auth.users u where u.id = auth.uid(); return '[]'; end $$`,
      /the claim lost its checks/,
    ],
    [
      'a plain = email CHECK',
      `alter table public.members drop constraint members_email_normalized,
         add constraint members_email_normalized
         check (email = public.normalize_member_email(email))`,
      /the email CHECK/,
    ],
    [
      'members.email readable',
      'grant select (email) on public.members to authenticated',
      /column grants are wrong/,
    ],
    // #119: every members column is checked before the smoke reads it.
    [
      'members.group_id not readable',
      'revoke select (group_id) on public.members from authenticated',
      /members column grants are wrong: group_id/,
    ],
    [
      'members.created_at not readable',
      'revoke select (created_at) on public.members from authenticated',
      /members column grants are wrong: created_at/,
    ],
    [
      'an unclassified members column',
      'alter table public.members add column nickname text',
      /members column grants are wrong: nickname/,
    ],
    [
      'invite_pending not readable',
      'revoke select (invite_pending) on public.members from authenticated',
      /column grants are wrong/,
    ],
    [
      'remove_member keeping the email',
      `create or replace function public.remove_member(
         p_group_id uuid, p_request_id uuid, p_member_id uuid)
       returns jsonb language plpgsql volatile security definer set search_path = ''
       as $$ begin update public.members m set removed_at = now()
         where m.id = p_member_id; return null; end $$`,
      /remove_member keeps the email/,
    ],
    [
      'invite_pending missing from the snapshot',
      `create or replace function public.get_group_snapshot(p_group_id uuid)
       returns jsonb language sql stable set search_path = '' as $$
         -- 'capabilities', jsonb_build_object('ledger_edit', true,
         -- 'split_types', jsonb_build_array('equal', 'exact', 'percentage', 'shares'))
         -- 'version', e.version  'input_value', s.input_value::text
         -- 'account_deleted', m.account_deleted_at is not null
         select '{}'::jsonb $$`,
      /invite_pending not in the reads/,
    ],
    // #27: preferences.
    [
      'a profiles policy readable by anyone',
      `alter policy profiles_select on public.profiles using (true)`,
      /unexpected policies/,
    ],
    [
      'authenticated writing profiles directly',
      'grant update on public.profiles to authenticated',
      /authenticated has UPDATE on profiles/,
    ],
    [
      'set_preferences for anon',
      'grant execute on function public.set_preferences(text, text, text) to anon',
      /definer\/EXECUTE wrong/,
    ],
    [
      'profiles outliving its user',
      `alter table public.profiles drop constraint profiles_user_id_fkey,
         add foreign key (user_id) references auth.users (id)`,
      /does not cascade from auth.users/,
    ],
    // #10: split types.
    [
      'the old save_expense left behind',
      `create function public.save_expense(
         p_group_id uuid, p_request_id uuid, p_amount_minor text, p_currency text,
         p_payer_member_id uuid, p_participant_ids uuid[], p_occurred_on date,
         p_category_id uuid, p_description text, p_notes text default null)
       returns jsonb language sql volatile security definer
       set search_path = '' as $$ select null::jsonb $$;
       revoke all on function public.save_expense(uuid, uuid, text, text, uuid, uuid[], date, uuid, text, text)
         from public, anon, authenticated, service_role;
       grant execute on function public.save_expense(uuid, uuid, text, text, uuid, uuid[], date, uuid, text, text)
         to authenticated`,
      // The first guard to see it: an EXECUTE grant on an unlisted signature.
      /definer\/EXECUTE wrong: .*public\.save_expense\(uuid,uuid,text,text,uuid,uuid\[\],date,uuid,text,text\)/,
    ],
    [
      'split_weights callable by authenticated',
      'grant execute on function public.split_weights(text, text[], uuid[], bigint, text) to authenticated',
      /definer\/EXECUTE wrong/,
    ],
    [
      'the snapshot without split_types',
      `create or replace function public.get_group_snapshot(p_group_id uuid)
       returns jsonb language sql stable set search_path = ''
       as $$
         -- 'version', e.version
         select jsonb_build_object(
           'capabilities', jsonb_build_object('ledger_edit', true)) $$`,
      /lost capabilities.split_types/,
    ],
    // #11: edits and deletes.
    [
      'delete_expense for anon',
      'grant execute on function public.delete_expense(uuid, uuid, integer, uuid) to anon',
      /definer\/EXECUTE wrong/,
    ],
    [
      'delete_settlement accepting a stranger',
      `create or replace function public.delete_settlement(
         p_group_id uuid, p_settlement_id uuid, p_request_id uuid)
       returns jsonb language plpgsql volatile security definer
       set search_path = '' as $$ begin
         -- keeps errcode = 'PT404' in the text; answers anyone
         return '{}'::jsonb;
       end $$`,
      /a group write accepted a stranger/,
    ],
    [
      'the snapshot without capabilities',
      `create or replace function public.get_group_snapshot(p_group_id uuid)
       returns jsonb language sql stable set search_path = ''
       as $$ select null::jsonb $$`,
      /lost capabilities.ledger_edit or expenses\[\].version/,
    ],
    [
      'update_expense back on btrim',
      `create or replace function public.update_expense(
         p_group_id uuid, p_expense_id uuid, p_expected_version integer,
         p_request_id uuid, p_amount_minor text, p_currency text,
         p_payer_member_id uuid, p_participant_ids uuid[],
         p_occurred_on date, p_category_id uuid, p_description text,
         p_notes text default null, p_split_type text default null,
         p_split_values text[] default null, p_manual_rate text default null,
         p_expected_epoch integer default null)
       returns jsonb language plpgsql volatile security definer
       set search_path = '' as $$ begin
         if btrim(p_description) = '' then return null; end if;
         raise exception 'NOT_A_MEMBER' using errcode = '42501';
         raise exception 'X' using errcode = 'PT404';
       end $$`,
      /btrim is back in public.update_expense/,
    ],
    // #72: category writes.
    [
      'the predefined Other renamed',
      `update public.categories set name = 'Misc'
        where group_id is null and name = 'Other'`,
      /exactly one predefined Other/,
    ],
    [
      'create_category for anon',
      'grant execute on function public.create_category(uuid, uuid, text, text) to anon',
      /definer\/EXECUTE wrong/,
    ],
    [
      'category_icons callable by authenticated',
      'grant execute on function public.category_icons() to authenticated',
      /definer\/EXECUTE wrong/,
    ],
    [
      'an icon the UI cannot render',
      `create or replace function public.category_icons() returns text[]
       language sql immutable parallel safe security invoker
       set search_path = '' as $$ select array['skull'] $$`,
      /differs from the UI's nine/,
    ],
    [
      'delete_category accepting a stranger',
      `create or replace function public.delete_category(
         p_group_id uuid, p_request_id uuid, p_category_id uuid,
         p_expected_revision text)
       returns jsonb language sql volatile security definer
       set search_path = '' as $$ select '{}'::jsonb $$`,
      /a group write accepted a stranger/,
    ],
    [
      'create_category back on btrim',
      `create or replace function public.create_category(
         p_group_id uuid, p_request_id uuid, p_name text, p_icon text)
       returns jsonb language plpgsql volatile security definer
       set search_path = '' as $$ begin
         if btrim(p_name) = '' then return null; end if;
         raise exception 'NOT_A_MEMBER' using errcode = '42501';
       end $$`,
      /btrim is back in public.create_category/,
    ],
    [
      'trim_ws reduced to spaces',
      `create or replace function public.trim_ws(t text) returns text
       language sql immutable parallel safe security invoker
       set search_path = '' as $$ select btrim(t) $$`,
      /trim_ws no longer strips/,
    ],
    // #12: the FX cache.
    [
      'RLS off on fx_snapshots',
      'alter table public.fx_snapshots disable row level security',
      /RLS off: fx_snapshots/,
    ],
    [
      'a write grant on fx_snapshot_rates',
      'grant insert on public.fx_snapshot_rates to authenticated',
      /authenticated has INSERT on fx_snapshot_rates/,
    ],
    [
      'a service_role write grant on fx_snapshots',
      'grant update on public.fx_snapshots to service_role',
      /service_role has UPDATE on fx_snapshots/,
    ],
    [
      'fx_snapshots readable by anon',
      'grant select on public.fx_snapshots to anon',
      /anon can read fx_snapshots/,
    ],
    [
      'an fx policy for anon',
      'alter policy fx_snapshot_rates_select on public.fx_snapshot_rates to anon, authenticated',
      /unexpected policies/,
    ],
    [
      'fx_pair for anon',
      'grant execute on function public.fx_pair(text, text) to anon',
      /definer\/EXECUTE wrong/,
    ],
    [
      'fx_pair as an invoker',
      'alter function public.fx_pair(text, text) security invoker',
      /definer\/EXECUTE wrong/,
    ],
    [
      'fx_pair volatile',
      'alter function public.fx_pair(text, text) volatile',
      /fx_pair is not a stable definer/,
    ],
    [
      'a second fx_pair',
      `create function public.fx_pair(p_from text) returns jsonb
       language sql stable security invoker set search_path = ''
       as $$ select null::jsonb $$;
       revoke all on function public.fx_pair(text)
         from public, anon, authenticated, service_role`,
      /fx_pair overloads/,
    ],
    [
      'the rate check without NaN and the decimal limit',
      `alter table public.fx_snapshot_rates
         drop constraint fx_snapshot_rates_rate_check;
       alter table public.fx_snapshot_rates
         add constraint fx_snapshot_rates_rate_check
         check (rate > 0 and rate <= 1000000000)`,
      /fx: constraints differ/,
    ],
    // NOT NULL is no pg_constraint row on PG17: pinned per column.
    [
      'fx_snapshot_rates.rate nullable',
      'alter table public.fx_snapshot_rates alter column rate drop not null',
      /fx: columns, NOT NULL or collation differ/,
    ],
    [
      'fx_snapshots.provider_updated_at nullable',
      'alter table public.fx_snapshots alter column provider_updated_at drop not null',
      /fx: columns, NOT NULL or collation differ/,
    ],
    [
      'fx_snapshots.next_update_at nullable',
      'alter table public.fx_snapshots alter column next_update_at drop not null',
      /fx: columns, NOT NULL or collation differ/,
    ],
    [
      'fx_snapshots.fetched_at nullable',
      'alter table public.fx_snapshots alter column fetched_at drop not null',
      /fx: columns, NOT NULL or collation differ/,
    ],
    [
      'quote under the default collation',
      `alter table public.fx_snapshot_rates
         alter column quote type text collate "default"`,
      /fx: columns, NOT NULL or collation differ/,
    ],
    [
      'no cap on next_update_at',
      'alter table public.fx_snapshots drop constraint fx_snapshots_check',
      /fx: constraints differ/,
    ],
    [
      'infinite update times allowed',
      'alter table public.fx_snapshots drop constraint fx_snapshots_provider_updated_at_check',
      /fx: constraints differ/,
    ],
    [
      'cross_rate callable by authenticated',
      'grant execute on function money.cross_rate(numeric, numeric) to authenticated',
      /authenticated has a privilege/,
    ],
    [
      'cross_rate with round() instead of half-even',
      `create or replace function money.cross_rate(from_usd numeric, to_usd numeric)
       returns numeric language sql immutable security invoker
       set search_path = '' as $$ select trim_scale(round(to_usd / from_usd, 12)) $$`,
      /cross_rate is not rounding/,
    ],
    [
      'fx_pair(USD, USD) not the identity',
      `create or replace function public.fx_pair(p_from text, p_to text)
       returns jsonb language sql stable security definer
       set search_path = '' as $$
         -- keeps the refresher block's pin, so the smoke is what fails:
         -- and s.provider_updated_at <= now() + interval '5 minutes'
         -- and not s.quarantined
         select null::jsonb $$`,
      /fx_pair\(USD, USD\) is not the identity/,
    ],
    // #12 step 2: the refresher.
    [
      'RLS off on fx_refresh_state',
      'alter table public.fx_refresh_state disable row level security',
      /RLS off: fx_refresh_state/,
    ],
    [
      'fx_refresh_state readable by authenticated',
      'grant select on public.fx_refresh_state to authenticated',
      /authenticated can read fx_refresh_state/,
    ],
    [
      'a service_role write grant on fx_refresh_state',
      'grant update on public.fx_refresh_state to service_role',
      /service_role has UPDATE on fx_refresh_state/,
    ],
    [
      'a refresher RPC for authenticated',
      'grant execute on function public.fx_claim_refresh(integer) to authenticated',
      /function definer\/EXECUTE wrong: public\.fx_claim_refresh/,
    ],
    [
      'a refresher RPC without service_role',
      'revoke execute on function public.fx_record_failure(uuid, text) from service_role',
      /function definer\/EXECUTE wrong: public\.fx_record_failure/,
    ],
    [
      'the lease helper for service_role',
      'grant execute on function public.fx_hold_lease(uuid) to service_role',
      /function definer\/EXECUTE wrong: public\.fx_hold_lease/,
    ],
    [
      'another service_role function',
      'grant execute on function public.fx_pair(text, text) to service_role',
      /function definer\/EXECUTE wrong: public\.fx_pair/,
    ],
    [
      'a refresher RPC as an invoker',
      'alter function public.fx_apply_snapshot(uuid, timestamptz, timestamptz, jsonb) security invoker',
      /function definer\/EXECUTE wrong: public\.fx_apply_snapshot/,
    ],
    [
      'no state row',
      'delete from public.fx_refresh_state',
      /fx refresher: 0 state rows/,
    ],
    [
      'no budget bound on the column',
      'alter table public.fx_refresh_state drop constraint fx_refresh_state_attempts_month_check',
      /fx refresher: constraints differ/,
    ],
    [
      'a second claim overload',
      `create function public.fx_claim_refresh() returns uuid
       language sql volatile security invoker set search_path = ''
       as $$ select null::uuid $$;
       revoke all on function public.fx_claim_refresh()
         from public, anon, authenticated, service_role`,
      /fx refresher: 5 overloads/,
    ],
    [
      'a claim without the row lock',
      CLAIM.replace(
        'from public.fx_refresh_state where id for update',
        'from public.fx_refresh_state where id',
      ),
      /the claim lock, cooldown, budget or lease check changed/,
    ],
    [
      'a failure record without the lease check',
      FAIL.replace(
        'v_now := public.fx_hold_lease(p_token);',
        'v_now := now();',
      ),
      /the claim lock, cooldown, budget or lease check changed/,
    ],
    [
      'a claim on the transaction clock',
      CLAIM.replace('v_now := clock_timestamp();', 'v_now := now();'),
      /lock-then-clock order or the untrusted-snapshot skip changed/,
    ],
    [
      'fx_pair serving untrusted snapshots',
      `create or replace function public.fx_pair(p_from text, p_to text)
       returns jsonb language sql stable security definer
       set search_path = '' as $$ select '{"rate": "1", "snapshot_id": null, "next_update_at": null, "provider_updated_at": null}'::jsonb $$`,
      /lock-then-clock order or the untrusted-snapshot skip changed/,
    ],
    [
      'RLS off on fx_snapshot_quarantine',
      'alter table public.fx_snapshot_quarantine disable row level security',
      /RLS off: fx_snapshot_quarantine/,
    ],
    [
      'fx_snapshot_quarantine readable by authenticated',
      'grant select on public.fx_snapshot_quarantine to authenticated',
      /authenticated can read fx_snapshot_quarantine/,
    ],
    [
      'a service_role write grant on fx_snapshot_quarantine',
      'grant insert on public.fx_snapshot_quarantine to service_role',
      /service_role has INSERT on fx_snapshot_quarantine/,
    ],
    [
      'a policy on fx_snapshot_quarantine',
      `create policy q_read on public.fx_snapshot_quarantine
         for select to authenticated using (true)`,
      /unexpected policies/,
    ],
    [
      'a quarantine without its FK',
      'alter table public.fx_snapshot_quarantine drop constraint fx_snapshot_quarantine_superseded_by_fkey',
      /fx refresher: constraints differ/,
    ],
    [
      'a claim ignoring the quarantine',
      CLAIM.replace(
        `
     and not s.quarantined`,
        '',
      ),
      /the snapshot quarantine changed/,
    ],
    // Round 3: provider times unique among live snapshots only.
    [
      'the old global unique restored',
      `alter table public.fx_snapshots
         add constraint fx_snapshots_provider_updated_at_key unique (provider_updated_at)`,
      /fx: constraints differ/,
    ],
    [
      'a global unique index on the time',
      `create unique index fx_snapshots_time_all
         on public.fx_snapshots (provider_updated_at)`,
      /fx_snapshots unique indexes differ/,
    ],
    [
      'the partial unique index dropped',
      'drop index public.fx_snapshots_provider_updated_at_live_key',
      /fx_snapshots unique indexes differ/,
    ],
    [
      'the partial index over every row',
      `drop index public.fx_snapshots_provider_updated_at_live_key;
       create unique index fx_snapshots_provider_updated_at_live_key
         on public.fx_snapshots (provider_updated_at)`,
      /fx_snapshots unique indexes differ/,
    ],
    [
      'a quarantine row without the flag FK',
      `alter table public.fx_snapshot_quarantine
         drop constraint fx_snapshot_quarantine_snapshot_id_quarantined_fkey`,
      /fx refresher: constraints differ/,
    ],
    [
      'a snapshot flagged without its quarantine row',
      `insert into public.fx_snapshots
         (provider_updated_at, next_update_at, quarantined)
       values (now(), now() + interval '1 hour', true)`,
      /snapshots flagged quarantined without a quarantine row/,
    ],
    [
      'fx_snapshots.quarantined writable by authenticated',
      'grant update (quarantined) on public.fx_snapshots to authenticated',
      /authenticated has column-level UPDATE on fx_snapshots/,
    ],
    [
      'an apply that quarantines nothing',
      APPLY.replace(
        'insert into public.fx_snapshot_quarantine (snapshot_id, superseded_by)',
        'insert into public.fx_snapshot_quarantine (superseded_by, snapshot_id)',
      ),
      /the snapshot quarantine changed/,
    ],
    [
      'a breaker code dropped',
      FAIL.replace("'MISSING_KEY', ", ''),
      /the breaker codes changed/,
    ],
    // #12 step 3: foreign currencies in the write RPCs.
    [
      'a stale flag allowed without a market provider time',
      'alter table public.settlements drop constraint settlements_fx_stale_at_save_market',
      /stale-at-save constraints differ/,
    ],
    [
      'a stale-at-save check left NOT VALID',
      `alter table public.expenses drop constraint expenses_fx_stale_at_save_market;
       alter table public.expenses add constraint expenses_fx_stale_at_save_market
         check (not fx_stale_at_save
                or (fx_source = 'market' and fx_provider_ts is not null)) not valid`,
      // The definition pin sees it first (Postgres prints "NOT VALID").
      /stale-at-save constraints differ: .*NOT VALID/,
    ],
    [
      'update_expense moving a kept row to the current quote currency',
      UPDATE.replace(
        'quote := cur.fx_quote_ccy;',
        'quote := grp.default_currency;',
      ),
      /update_expense lost the cross-epoch rule/,
    ],
    [
      'rebase_plan bounding only the nets, not the gross columns',
      PLAN.replace(
        'greatest(a.paid, a.owed, a.sent, a.received)',
        'greatest(0, 0)',
      ),
      /rebase_plan lost its stale-rate-first order or its balance bounds/,
    ],
    [
      'rebase_plan checking the confirmed snapshot only after the amounts',
      PLAN.replace('p_expected_snapshot is not null', 'false'),
      /rebase_plan lost its stale-rate-first order or its balance bounds/,
    ],
    [
      'a nullable stale flag',
      'alter table public.expenses alter column fx_stale_at_save drop not null',
      /fx_stale_at_save is not boolean NOT NULL DEFAULT false/,
    ],
    [
      'fx_write_rate callable by authenticated',
      'grant execute on function public.fx_write_rate(text, text, numeric, timestamptz) to authenticated',
      /definer\/EXECUTE wrong/,
    ],
    [
      'fx_rate_status with a 1 h grace',
      RATE_STATUS.replace("interval '3 hours'", "interval '1 hours'"),
      /fx_rate_status is not policy\.ts/,
    ],
    [
      'fx_rate_status trusting a provider time 50 minutes ahead',
      RATE_STATUS.replace(
        "at + interval '5 minutes'",
        "at + interval '50 minutes'",
      ),
      /fx_rate_status is not policy\.ts/,
    ],
    [
      'max_original without its step bound',
      MAX_ORIGINAL.replace('if steps > 50 then', 'if steps > 5000 then'),
      /max_original lost its step bound/,
    ],
    [
      'save_expense without the zero rule',
      SAVE.replace(
        "raise exception 'AMOUNT_CONVERTS_TO_ZERO'",
        "raise exception 'X'",
      ),
      /save_expense.* lost the manual-rate parse/,
    ],
    [
      'save_expense hashing no manual rate',
      SAVE.replace(
        "jsonb_build_object('manual_rate', manual::text)",
        "'{}'::jsonb",
      ),
      /save_expense.* lost the manual-rate parse/,
    ],
    [
      'a settlement cap past the transaction limit',
      SETTLE.replace('to_net::numeric, 999999999999999);', 'to_net::numeric);'),
      /record_settlement lost the transaction-capped cap/,
    ],
    [
      "a refusal's detail in the group currency",
      SETTLE.replace('detail = max_x::text;', 'detail = cap::text;'),
      /record_settlement lost the transaction-capped cap or the max_original search/,
    ],
    // #117: leave a group.
    [
      'leave_group callable by anon',
      'grant execute on function public.leave_group(uuid, uuid, text) to anon',
      /definer\/EXECUTE wrong/,
    ],
    [
      'leave_group as an invoker',
      'alter function public.leave_group(uuid, uuid, text) security invoker',
      /definer\/EXECUTE wrong/,
    ],
    [
      'leave_group keeping the email',
      LEAVE.replace('set user_id = null, email = null', 'set user_id = null'),
      /leave_group lost .* or keeps the email/,
    ],
    [
      'leave_group replaying anyone’s receipt before authorizing',
      LEAVE.replace('and x.created_by = uid', ''),
      /leave_group lost .* or keeps the email/,
    ],
    [
      'leave_group replaying any hash before authorizing',
      LEAVE.replace('and x.request_hash = hash;', ';'),
      /leave_group lost .* or keeps the email/,
    ],
    [
      // The hash names the operation and the actor too, so behaviour can't
      // tell these filters apart: the source pins them.
      'leave_group replaying another operation before authorizing',
      LEAVE.replace("and x.operation = 'leave_group' and", 'and'),
      /leave_group lost .* or keeps the email/,
    ],
    [
      'leave_group keeping a pending invite to the leaver',
      LEAVE.replace(
        'set email = null\n     where m.group_id = p_group_id and m.email = addr',
        'set email = m.email\n     where m.group_id = p_group_id and m.email = addr',
      ),
      /leave_group lost .* or keeps the email/,
    ],
    [
      'leave_group reading the auth row without holding it',
      LEAVE.replace('     for share;\n', '     ;\n'),
      /leave_group lost .* or keeps the email/,
    ],
    [
      'leave_group letting the owner leave',
      LEAVE.replace("raise exception 'OWNER_CANNOT_LEAVE'", "raise notice 'X'"),
      /leave_group lost .* or keeps the email/,
    ],
    [
      'a second leave_group overload',
      `create function public.leave_group(uuid, uuid) returns jsonb
         language sql security invoker set search_path = ''
         as $$ select null::jsonb $$;
       revoke all on function public.leave_group(uuid, uuid)
         from public, anon, authenticated, service_role`,
      /leave group: 2 overloads/,
    ],
  ])('fail on %s', async (_, breakIt, message) => {
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query(breakIt)
      await expect(client.query(body)).rejects.toThrow(message)
    } finally {
      await client.query('rollback')
      client.release()
    }
  })
})
