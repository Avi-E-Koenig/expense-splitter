'use client'

import { useEffect, useState } from 'react'
import { readFxPairAction } from '@/app/groups/[id]/fx-actions'
import { staleAt } from '@/lib/fx/policy'
import { parseFxPair, type QuoteState } from '@/lib/fx/quote'
import type { CurrencyCode } from '@/lib/money/currencies'

/** How long a pair read is reused before the form asks again. */
const REUSE_MS = 5 * 60 * 1000

interface Entry {
  state: QuoteState
  at: number
}

/**
 * The market pair for 1 `from` = rate `to`, read through fx_pair while
 * `enabled` (the form is open and the currency is foreign). Same currency:
 * nothing is read. Answers for a pair the form has moved away from are
 * dropped; a pair read in the last few minutes is reused.
 *
 * `checkedAt` (the policy's "now") is re-taken whenever the form opens
 * and at the instant the pair turns stale (lib/fx/policy staleAt), so an
 * open form shows the outdated warning on time and a reused read is
 * judged on the clock, not on when it arrived.
 */
export function useFxQuote(
  from: CurrencyCode,
  to: CurrencyCode,
  enabled: boolean,
): QuoteState | null {
  const key = `${from}>${to}`
  const [cache, setCache] = useState<Map<string, Entry>>(() => new Map())
  const active = enabled && from !== to
  const entry = active ? cache.get(key) : undefined
  // The policy's "now": set on opening (or a pair change), and again at
  // the stale deadline of the pair shown.
  const [now, setNow] = useState<Date | null>(null)
  useEffect(() => {
    if (!active) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the clock on opening
    setNow(new Date())
  }, [active, key])
  const ready = entry?.state.kind === 'ready' ? entry.state : null
  // The time the shown status is judged at (what this hook returns).
  const judgedAt =
    ready && now && now > ready.checkedAt ? now : (ready?.checkedAt ?? null)
  useEffect(() => {
    if (!active || !ready || !judgedAt) return
    // Armed from the judged time, not the clock now: if the clock has
    // passed the deadline since that render, wake at once.
    const at = staleAt(ready.quote, judgedAt)
    if (at === null) return
    // +1 ms: the deadline itself is the first stale instant. A timer can
    // fire a little early by the wall clock (seen live: 2-3 ms), so each
    // new judgement re-arms it until the pair is judged stale.
    const timer = setTimeout(
      () => setNow(new Date()),
      Math.max(0, at.getTime() - Date.now() + 1),
    )
    return () => clearTimeout(timer)
  }, [active, ready, judgedAt])

  useEffect(() => {
    if (!active) return
    const now = Date.now()
    const have = cache.get(key)
    if (have && have.state.kind !== 'error' && now - have.at < REUSE_MS) return
    let current = true
    const put = (state: QuoteState) =>
      setCache((c) => new Map(c).set(key, { state, at: Date.now() }))
    put({ kind: 'loading' })
    readFxPairAction(from, to)
      .then((result) => {
        if (!current) return
        if (result.status !== 'ok') return put({ kind: 'error' })
        const quote = parseFxPair(result.pair)
        put(
          quote
            ? { kind: 'ready', quote, checkedAt: new Date() }
            : { kind: 'missing' },
        )
      })
      .catch(() => {
        if (current) put({ kind: 'error' })
      })
    return () => {
      current = false
      // An abandoned read: forget it, so coming back reads again.
      setCache((c) => {
        if (c.get(key)?.state.kind !== 'loading') return c
        const next = new Map(c)
        next.delete(key)
        return next
      })
    }
    // The cache itself is not a trigger: only the pair (and opening).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, key])

  if (!active) return null
  if (ready && judgedAt && judgedAt !== ready.checkedAt) {
    return { ...ready, checkedAt: judgedAt }
  }
  return entry?.state ?? { kind: 'loading' }
}
