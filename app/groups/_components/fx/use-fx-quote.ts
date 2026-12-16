'use client'

import { useEffect, useState } from 'react'
import { readFxPairAction } from '@/app/groups/[id]/fx-actions'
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
 * `checkedAt` (the policy's "now") is the time the answer arrived.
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
  return entry?.state ?? { kind: 'loading' }
}
