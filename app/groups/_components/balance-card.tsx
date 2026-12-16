import type { Balance, Group } from '@/lib/dashboard/rows'
import { position } from '@/lib/dashboard/present'
import { Money, SignedAmount, TONE_TEXT, ToneIcon } from './money'

const HEADLINE = {
  owed: 'You are owed',
  owe: 'You owe',
  settled: 'You are settled up',
}

const DETAIL = {
  owed: 'Others owe you across this group.',
  owe: 'You owe others across this group.',
  settled: 'Nobody owes you and you owe nobody.',
}

const SURFACE = {
  owed: 'border-owed bg-owed-subtle',
  owe: 'border-owe bg-owe-subtle',
  settled: 'border-border bg-surface',
}

/** Your position in the group first: net, then what you paid vs. your share. */
export function BalanceCard({
  locale,
  group,
  balance,
}: {
  /** The page's number-format locale (#27). */
  locale: string
  group: Group
  balance: Balance
}) {
  const { tone } = position(balance.net, group.currency)
  return (
    <section
      aria-labelledby="your-balance"
      className={`rounded-xl border p-5 ${SURFACE[tone]}`}
    >
      <h2 id="your-balance" className="sr-only">
        Your balance
      </h2>
      <div className="flex items-start gap-3">
        <span className={`rounded-lg bg-surface p-2 ${TONE_TEXT[tone]}`}>
          <ToneIcon tone={tone} className="size-5" />
        </span>
        <div className="min-w-0">
          <p className="text-sm text-text-secondary">{HEADLINE[tone]}</p>
          <p className="text-3xl font-medium">
            <SignedAmount
              locale={locale}
              net={balance.net}
              currency={group.currency}
            />
          </p>
          <p className="mt-1 text-xs text-text-secondary">{DETAIL[tone]}</p>
        </div>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-4 border-t border-border-subtle pt-4 text-sm">
        <div>
          <dt className="text-text-secondary">You paid</dt>
          <dd className="font-medium">
            <Money
              locale={locale}
              minor={balance.paid}
              currency={group.currency}
            />
          </dd>
        </div>
        <div>
          <dt className="text-text-secondary">Your share</dt>
          <dd className="font-medium">
            <Money
              locale={locale}
              minor={balance.owed}
              currency={group.currency}
            />
          </dd>
        </div>
      </dl>
    </section>
  )
}
