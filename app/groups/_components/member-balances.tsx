import type { Balance, Group, Member } from '@/lib/dashboard/rows'
import { position } from '@/lib/dashboard/present'
import { Avatar, SignedAmount, TONE_TEXT, ToneIcon } from './money'

const VERB = { owed: 'is owed', owe: 'owes', settled: 'settled up' }
const YOUR_VERB = { owed: 'are owed', owe: 'owe', settled: 'settled up' }

/**
 * Every member's net. A removed member is listed only while they still
 * have a balance (they keep it after removal).
 */
export function MemberBalances({
  group,
  members,
  balances,
}: {
  group: Group
  members: Member[]
  balances: Balance[]
}) {
  const net = new Map(balances.map((b) => [b.memberId, b.net]))
  const shown = members.filter(
    (m) => !m.removed || (net.get(m.id) ?? 0n) !== 0n,
  )
  return (
    <section
      aria-labelledby="member-balances"
      className="rounded-xl border border-border bg-surface"
    >
      <h2
        id="member-balances"
        className="border-b border-border-subtle px-5 py-3 font-semibold"
      >
        Member balances
      </h2>
      <ul className="divide-y divide-border-subtle">
        {shown.map((m) => {
          const value = net.get(m.id) ?? 0n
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
                    net={value}
                    currency={group.currency}
                    className="font-medium"
                  />
                )}
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
