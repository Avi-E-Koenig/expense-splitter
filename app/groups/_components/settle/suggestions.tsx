'use client'

import { useNumberLocale } from '@/lib/money/number-locale'
import { PartyPopper } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { memberName, money } from '@/lib/dashboard/present'
import type { Balance, Group, Member } from '@/lib/dashboard/rows'
import { MAX_ABS_AMOUNT_MINOR } from '@/lib/money/decimal'
import type { Debt } from '@/lib/money/settle-types'
import {
  comparison,
  paymentsFor,
  settlePlan,
  type SettlePlan,
  type Suggestion,
} from '@/lib/settlements/suggest'
import { graphLayout } from '@/lib/settlements/graph'
import { useSettleIfAny } from './settle-provider'

/**
 * Settle-up suggestions (#26), from the snapshot's settled numbers (never
 * an optimistic overlay): the payments that would square the group, each
 * with a Record button that opens the payment form for that pair and
 * amount; balances under the small-balance threshold apart; how the
 * suggestions compare with who owes whom directly (a picture and an
 * equally prominent text list); and how each balance comes about. A
 * fully settled group gets "All settled up!", announced when it happens
 * (never on load).
 */
export function SettleSuggestions({
  group,
  members,
  balances,
  debts,
  count,
  smallBalanceMinor,
}: {
  group: Group
  members: Member[]
  balances: Map<string, Balance>
  /**
   * The whole ledger as debts and how many expenses and settlements it
   * holds (#166: from the server's summary, never the list's pages).
   */
  debts: readonly Debt[]
  count: number
  /**
   * Below this (group minor units) a payment is a small balance; null
   * shows every balance (lib/settlements/suggest.ts smallBalanceThreshold).
   */
  smallBalanceMinor: bigint | null
}) {
  const locale = useNumberLocale()
  const plan = useMemo(
    () =>
      settlePlan(
        members.map((m) => ({
          id: m.id,
          order: m.sortOrder,
          net: balances.get(m.id)?.net ?? 0n,
        })),
        { debts, count },
        smallBalanceMinor,
      ),
    [members, balances, debts, count, smallBalanceMinor],
  )
  const settled = plan?.settled ?? false
  const announcement = useSettledAnnouncement(settled)
  const name = (id: string) => {
    const m = members.find((x) => x.id === id)
    if (!m) return 'A member'
    return m.isYou ? `${m.name} (you)` : memberName(m)
  }

  if (!plan || count === 0) {
    return <LiveNote text={announcement} />
  }
  return (
    <section
      aria-labelledby="suggested-settlements"
      className="space-y-4 rounded-xl border border-border bg-surface p-4"
    >
      <h2 id="suggested-settlements" className="text-lg font-semibold">
        Suggested settlements
      </h2>
      {settled ? (
        <AllSettled />
      ) : (
        <>
          {plan.suggestions.length > 0 && (
            <ol className="space-y-2">
              {plan.suggestions.map((s) => (
                <SuggestionCard
                  key={`${s.from}-${s.to}`}
                  s={s}
                  group={group}
                  name={name}
                />
              ))}
            </ol>
          )}
          {smallBalanceMinor !== null && plan.small.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold">Small balances left</h3>
              <p className="text-xs text-text-secondary">
                Under {money(smallBalanceMinor, group.currency, locale)} each:
                not suggested, but you can still record them.
              </p>
              <ul className="mt-2 space-y-2">
                {plan.small.map((s) => (
                  <SuggestionCard
                    key={`${s.from}-${s.to}`}
                    s={s}
                    group={group}
                    name={name}
                    small
                  />
                ))}
              </ul>
            </div>
          )}
          <Comparison
            plan={plan}
            name={name}
            group={group}
            order={members.map((m) => m.id)}
          />
          <HowWeGotThis
            members={members}
            balances={balances}
            group={group}
            name={name}
          />
        </>
      )}
      <LiveNote text={announcement} />
    </section>
  )
}

/** "All settled up!" is announced when it happens, never on load. */
function useSettledAnnouncement(settled: boolean): string {
  const [text, setText] = useState('')
  const was = useRef(settled)
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- announce a change of the server's data */
    if (settled && !was.current) {
      setText('All settled up! Nobody owes anyone in this group.')
    } else if (!settled) {
      setText('')
    }
    /* eslint-enable react-hooks/set-state-in-effect */
    was.current = settled
  }, [settled])
  return text
}

function LiveNote({ text }: { text: string }) {
  return (
    <p aria-live="polite" className="sr-only">
      {text}
    </p>
  )
}

function SuggestionCard({
  s,
  group,
  name,
  small = false,
}: {
  s: Suggestion
  group: Group
  name: (id: string) => string
  small?: boolean
}) {
  const locale = useNumberLocale()
  const settle = useSettleIfAny()
  const label = `${name(s.from)} pays ${name(s.to)} ${money(s.amount, group.currency, locale)}`
  // One payment holds at most a transaction's limit: a larger suggestion
  // is recorded in parts; the plan recomputes after each.
  const first =
    s.amount > MAX_ABS_AMOUNT_MINOR ? MAX_ABS_AMOUNT_MINOR : s.amount
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3">
      <div className="min-w-0">
        <p className="[overflow-wrap:anywhere]">
          <span className="font-semibold">{name(s.from)}</span> pays{' '}
          <span className="font-semibold">{name(s.to)}</span>{' '}
          <span className="font-mono tabular-nums">
            {money(s.amount, group.currency, locale)}
          </span>
        </p>
        {small && (
          <p className="text-xs text-text-secondary">Small balance left</p>
        )}
        {s.payments > 1 && (
          <p className="text-xs text-text-secondary">
            Takes {s.payments} payments: one can be at most{' '}
            {money(MAX_ABS_AMOUNT_MINOR, group.currency, locale)}.
          </p>
        )}
      </div>
      {settle && (
        <button
          type="button"
          id={`suggest-${s.from}-${s.to}`}
          aria-label={`Record: ${label}`}
          onClick={(ev) =>
            settle.open(
              { fromId: s.from, toId: s.to, amount: first },
              ev.currentTarget,
            )
          }
          className="min-h-11 rounded-md bg-accent px-4 font-semibold text-white hover:bg-accent-hover dark:text-bg-primary"
        >
          Record
        </button>
      )}
    </li>
  )
}

/**
 * "Direct debts after netting and cycle cancellation: N → suggested: M",
 * as a picture and a text list side by side. A reduction is claimed only
 * when there is one.
 */
function Comparison({
  plan,
  name,
  group,
  order,
}: {
  plan: SettlePlan
  name: (id: string) => string
  group: Group
  /** Members in the group's order: both pictures place them alike. */
  order: readonly string[]
}) {
  const { direct, planned, fewer } = comparison(plan)
  const payments = (n: number) => `${n} ${n === 1 ? 'payment' : 'payments'}`
  const after = [...plan.suggestions, ...plan.small]
  const involved = new Set(
    [...plan.direct, ...after].flatMap((d) => [d.from, d.to]),
  )
  const nodes = order.filter((id) => involved.has(id))
  const listId = useId()
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold">Compared with direct debts</h3>
      <p className="text-sm">
        Direct debts after netting and cycle cancellation: {payments(direct)} →
        complete settlement plan: {payments(planned)}
        {plan.small.length > 0 && ' (small balances included)'}.{' '}
        {fewer
          ? `${payments(direct - planned)} fewer.`
          : 'No fewer payments than paying directly.'}
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-1">
        <DebtPanel
          title={`Direct debts: ${payments(direct)}`}
          debts={plan.direct}
          name={name}
          group={group}
          describedBy={`${listId}-direct`}
          nodes={nodes}
        />
        <DebtPanel
          title={`Complete settlement plan: ${payments(planned)}`}
          debts={after}
          name={name}
          group={group}
          describedBy={`${listId}-after`}
          nodes={nodes}
        />
      </div>
    </div>
  )
}

function DebtPanel({
  title,
  debts,
  name,
  group,
  describedBy,
  nodes,
}: {
  title: string
  debts: readonly Debt[]
  name: (id: string) => string
  group: Group
  describedBy: string
  nodes: readonly string[]
}) {
  const locale = useNumberLocale()
  return (
    <figure className="rounded-lg border border-border p-2">
      <figcaption className="text-xs font-semibold">{title}</figcaption>
      <DebtGraph
        debts={debts}
        name={name}
        describedBy={describedBy}
        nodes={nodes}
      />
      {debts.length === 0 ? (
        <p id={describedBy} className="text-sm">
          Nobody owes anyone.
        </p>
      ) : (
        <ul id={describedBy} className="space-y-1 text-sm">
          {debts.map((d) => (
            <li key={`${d.from}-${d.to}`} className="[overflow-wrap:anywhere]">
              {name(d.from)} → {name(d.to)}{' '}
              <span className="font-mono tabular-nums">
                {money(d.amount, group.currency, locale)}
              </span>
              {paymentsFor(d.amount) > 1 &&
                ` (${paymentsFor(d.amount)} payments)`}
            </li>
          ))}
        </ul>
      )}
    </figure>
  )
}

/**
 * Members on a circle, an arrow per debt. Decorative over the list it
 * describes (the list is the text alternative, shown beside it): nothing
 * in it is operable, so there is nothing for a keyboard to reach.
 */
function DebtGraph({
  debts,
  name,
  describedBy,
  nodes,
}: {
  debts: readonly Debt[]
  name: (id: string) => string
  describedBy: string
  /** Everyone in either picture, so both place each member alike. */
  nodes: readonly string[]
}) {
  const markerId = useId()
  if (debts.length === 0 || nodes.length === 0) return null
  // Scaled to the closest two members: a full group (20) keeps its
  // circles apart and every arrow forward (lib/settlements/graph.ts).
  const g = graphLayout(nodes.length)
  const index = (id: string) => nodes.indexOf(id)
  const stroke = 1.5
  return (
    <svg
      viewBox={`0 0 ${g.size} ${g.size}`}
      role="img"
      aria-label="Who pays whom, as arrows"
      aria-describedby={describedBy}
      className="mx-auto my-2 h-auto w-full max-w-64 text-text-secondary"
    >
      <defs>
        <marker
          id={markerId}
          viewBox="0 0 10 10"
          refX="10"
          refY="5"
          markerWidth={g.arrow / stroke}
          markerHeight={g.arrow / stroke}
          orient="auto-start-reverse"
        >
          <path d="M0,0 L10,5 L0,10 z" fill="currentColor" />
        </marker>
      </defs>
      {debts.map((d) => {
        const { from, to } = g.edge(index(d.from), index(d.to))
        return (
          <line
            key={`${d.from}-${d.to}`}
            data-from={d.from}
            data-to={d.to}
            x1={from.x}
            y1={from.y}
            x2={to.x}
            y2={to.y}
            stroke="currentColor"
            strokeWidth={stroke}
            markerEnd={`url(#${markerId})`}
          />
        )
      })}
      {nodes.map((id, i) => {
        const p = g.at(i)
        return (
          <g key={id}>
            <circle
              cx={p.x}
              cy={p.y}
              r={g.r}
              className="fill-surface stroke-current"
            />
            <text
              x={p.x}
              y={p.y + g.font * 0.35}
              textAnchor="middle"
              fontSize={g.font}
              className="fill-text-primary font-semibold"
            >
              {initials(name(id))}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

const initials = (name: string) =>
  name
    .replace(/\(you\)/, '')
    .trim()
    .split(/\s+/)
    .map((w) => w[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase()

/** Each member's net, as its parts: the maths behind the suggestions. */
function HowWeGotThis({
  members,
  balances,
  group,
  name,
}: {
  members: Member[]
  balances: Map<string, Balance>
  group: Group
  name: (id: string) => string
}) {
  const locale = useNumberLocale()
  const m = (v: bigint) => money(v, group.currency, locale)
  return (
    <details className="text-sm">
      <summary className="min-h-11 cursor-pointer py-2 font-semibold">
        How we got this
      </summary>
      <p className="text-text-secondary">
        Each net is what someone paid, minus their share, plus payments they
        made, minus payments they received. The suggestions pay the largest debt
        to the largest credit until every net is zero; each is at most what both
        sides can settle, so recording one only moves balances toward zero.
      </p>
      <ul className="mt-2 space-y-2">
        {members.map((member) => {
          const b = balances.get(member.id)
          if (!b) return null
          if (member.removed && b.net === 0n) return null
          return (
            <li key={member.id} className="[overflow-wrap:anywhere]">
              <span className="font-semibold">{name(member.id)}</span>: paid{' '}
              {m(b.paid)} − share {m(b.owed)} + paid back {m(b.settledOut)} −
              received {m(b.settledIn)} ={' '}
              <span className="font-semibold">
                {b.net > 0n
                  ? `is owed ${m(b.net)}`
                  : b.net < 0n
                    ? `owes ${m(-b.net)}`
                    : 'settled up'}
              </span>
            </li>
          )
        })}
      </ul>
    </details>
  )
}

/**
 * The settled state. The pop-in only plays without reduced motion; the
 * live region above says it in words.
 */
function AllSettled() {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(frame)
  }, [])
  return (
    <div
      className={`flex flex-col items-center gap-2 rounded-lg border border-owed bg-owed-subtle p-6 text-center motion-safe:transition motion-safe:duration-500 ${
        shown
          ? 'scale-100 opacity-100'
          : 'motion-safe:scale-90 motion-safe:opacity-0'
      }`}
    >
      <PartyPopper aria-hidden className="size-8 text-owed" />
      <p className="text-lg font-bold">All settled up!</p>
      <p className="text-sm text-text-secondary">
        Nobody owes anyone in this group.
      </p>
    </div>
  )
}
