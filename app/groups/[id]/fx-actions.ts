'use server'

import { isCurrencyCode } from '@/lib/money/currencies'
import { createActionClient } from '@/lib/supabase/server'

/**
 * fx_pair's answer for the entry forms' rate preview (docs/fx.md §2–3, §7).
 * The pair's JSON as the RPC returned it (lib/fx/quote.ts parses it), or
 * null when there is no market rate; `error` when the read itself failed.
 */
export type FxPairResult = { status: 'ok'; pair: unknown } | { status: 'error' }

/**
 * Read the market rate for 1 `from` = rate `to`, as the signed-in user
 * (fx_pair is executable by `authenticated` only). The same function the
 * write RPCs resolve with, so the preview converts with the rate the save
 * would use unless the cache refreshes in between (the save's answer then
 * says what it used).
 *
 * Read-only and never throws to the client.
 */
export async function readFxPairAction(
  from: string,
  to: string,
): Promise<FxPairResult> {
  if (!isCurrencyCode(from) || !isCurrencyCode(to)) return { status: 'error' }
  try {
    const supabase = await createActionClient()
    const { data, error } = await supabase.rpc('fx_pair', {
      p_from: from,
      p_to: to,
    })
    if (error) return { status: 'error' }
    return { status: 'ok', pair: data ?? null }
  } catch {
    return { status: 'error' }
  }
}
