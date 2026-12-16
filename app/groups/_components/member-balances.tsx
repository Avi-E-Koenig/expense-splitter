import type { Balance, Group, Member } from '@/lib/dashboard/rows'
import { DELETED_ACCOUNT_MARK, position } from '@/lib/dashboard/present'
import { Avatar, SignedAmount, TONE_TEXT, ToneIcon } from './money'
import { RecordPaymentButton, SettleRowButton } from './settle/settle-sheet'

const VERB = { owed: 'is owed', owe: 'owes', settled: 'settled up' }
const YOUR_VERB = { owed: 'are owed', owe: 'owe', settled: 'settled up' }

/**
 * Every member's net. A removed member is listed only while they still
 * have a balance (they keep it after removal). `balances` is checked
 * (balancesByMember): one per member, so none is ever assumed to be 0.
 *
 * Inside the page's settle provider it is also where payments start: a
 * general "Record a payment" in the heading, and a shortcut on each row
 * that can settle ("Pay Alex"). Outside one, those render nothing.
 */
export function MemberBalances({
  locale,
  group,
  members,
  balances,
}: {
  /** The page's number-format locale (#27). */
  locale: string
  group: Group
  members: Member[]
  balances: Map<string, Balance>
}) {
  const net = (id: string) => {
    const balance = balances.get(id)
    if (!balance) throw new Error('No balance for a member')
    return balance.net
  }
  const shown = members.filter((m) => !m.removed || net(m.id) !== 0n)
  return (
    <section
      aria-labelledby="member-balances"
      className="rounded-xl border border-border bg-surface"
    >
      {/* The button follows the heading on the left: below lg the
          floating Add expense button sits bottom-right, over whatever
          scrolls there (WCAG 2.5.8 target spacing). */}
      <div className="flex flex-wrap items-center gap-x-3 border-b border-border-subtle px-5 py-1.5">
        <h2 id="member-balances" className="py-1.5 font-semibold">
          Member balances
        </h2>
        <RecordPaymentButton />
      </div>
      <ul className="divide-y divide-border-subtle">
        {shown.map((m) => {
          const value = net(m.id)
          const { tone } = position(value, group.currency)
          return (
            <li
              key={m.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3"
            >
              <Avatar name={m.name} color={m.color} />
              <span className="min-w-0 flex-1 text-sm">
                {m.name}
                {m.isYou && <span className="text-text-secondary"> (you)</span>}
                {m.accountDeleted && (
                  <span className="text-text-secondary">
                    {' '}
                    {DELETED_ACCOUNT_MARK}
                  </span>
                )}
                {m.removed && (
                  <span className="text-text-secondary"> (removed)</span>
                )}
              </span>
              <span
                className={`flex items-center gap-1.5 text-sm ${TONE_TEXT[tone]}`}
              >
                <ToneIcon tone={tone} />
                <span>{(m.isYou ? YOUR_VERB : VERB)[tone]}</span>
                {tone !== 'settled' && (
                  <SignedAmount
                    locale={locale}
                    net={value}
                    currency={group.currency}
                    className="font-medium"
                  />
                )}
              </span>
              <SettleRowButton memberId={m.id} />
            </li>
          )
        })}
      </ul>
    </section>
  )
}
