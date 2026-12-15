/**
 * The PostgREST select lists the dashboard reads. Every bigint is cast to
 * text (`col::text`, aliased back to its own name), so amounts reach JS as
 * strings and rows.ts turns them into bigints. fx_rate is numeric, which
 * PostgREST would also send as a JSON number: cast too.
 *
 * Kept apart from queries.ts (server-only) so the database tests run
 * these exact strings against the local stack.
 */
export const GROUP_SELECT = 'id,name,description,default_currency,created_at'

export const MEMBER_SELECT =
  'id,group_id,user_id,display_name,avatar_color,sort_order,removed_at'

export const BALANCE_SELECT = [
  'group_id',
  'member_id',
  'paid_minor:paid_minor::text',
  'owed_minor:owed_minor::text',
  'settled_out_minor:settled_out_minor::text',
  'settled_in_minor:settled_in_minor::text',
  'net_minor:net_minor::text',
].join(',')

export const EXPENSE_SELECT = [
  'id',
  'description',
  'payer_member_id',
  'occurred_on',
  'created_at',
  'amount_minor:amount_minor::text',
  'currency',
  'group_amount_minor:group_amount_minor::text',
  'fx_rate:fx_rate::text',
  'split_type',
  'recurring_badge',
  'notes',
  'category:categories(name,icon)',
].join(',')

export const SPLIT_SELECT = [
  'expense_id',
  'member_id',
  'share_minor:share_minor::text',
  'owed_minor:owed_minor::text',
].join(',')

export const SETTLEMENT_SELECT = [
  'id',
  'from_member',
  'to_member',
  'occurred_on',
  'created_at',
  'amount_minor:amount_minor::text',
  'currency',
  'group_amount_minor:group_amount_minor::text',
  'note',
].join(',')
