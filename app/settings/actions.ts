'use server'

import { revalidatePath } from 'next/cache'
import { isRetryable } from '@/lib/auth/forms'
import type { SetPreferencesArgs } from '@/lib/preferences/contract'
import { createActionClient } from '@/lib/supabase/server'
import {
  isSetPreferencesArgs,
  rejected,
  saveOutcome,
  type SaveOutcome,
} from './save'

/**
 * Saving preferences (#27): one call to set_preferences as the signed-in
 * user. Null leaves a field as it is, so a form saves only what changed.
 * No receipt: last write wins, and a retry just sets the same values.
 * Never throws to the client.
 */
export async function savePreferencesAction(
  args: SetPreferencesArgs,
): Promise<SaveOutcome> {
  if (!isSetPreferencesArgs(args)) return rejected('BAD_REQUEST')
  try {
    const supabase = await createActionClient()
    const { data: claims, error: claimsError } = await supabase.auth.getClaims()
    if (claimsError && isRetryable(claimsError)) return { status: 'unknown' }
    if (typeof claims?.claims?.sub !== 'string') {
      return rejected('NOT_AUTHENTICATED')
    }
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
