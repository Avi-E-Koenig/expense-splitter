'use server'

import { revalidatePath } from 'next/cache'
import { isRetryable } from '@/lib/auth/forms'
import type { SetPreferencesArgs } from '@/lib/preferences/contract'
import { createActionClient } from '@/lib/supabase/server'
import { argsRefusal, rejected, saveOutcome, type SaveOutcome } from './save'

/**
 * Saving preferences (#27): one call to set_preferences as the signed-in
 * user. Null leaves a field as it is, so a form saves only what changed.
 * No receipt: last write wins, and a retry just sets the same values.
 * Never throws to the client.
 */
export async function savePreferencesAction(
  /** The account the page was rendered for: a stale tab can't write another's. */
  expectedUserId: string,
  args: SetPreferencesArgs,
): Promise<SaveOutcome> {
  if (typeof expectedUserId !== 'string') return rejected('BAD_REQUEST')
  const refusal = argsRefusal(args)
  if (refusal) return rejected(refusal)
  try {
    const supabase = await createActionClient()
    const { data: claims, error: claimsError } = await supabase.auth.getClaims()
    if (claimsError && isRetryable(claimsError)) return { status: 'unknown' }
    const userId = claims?.claims?.sub
    if (typeof userId !== 'string') return rejected('NOT_AUTHENTICATED')
    // Signed in as someone else since the page loaded.
    if (userId !== expectedUserId) return rejected('SESSION_CHANGED')
    const { data, error, status } = await supabase.rpc(
      'set_preferences',
      args as never,
    )
    const outcome = saveOutcome(data, error, status)
    // Every page that formats amounts reads these.
    if (outcome.status === 'saved') revalidatePath('/', 'layout')
    return outcome
  } catch {
    return { status: 'unknown' }
  }
}
