/**
 * The secret-key Supabase client (#28): bypasses RLS and can delete Auth
 * users, so it is the narrowest thing that works.
 * - `server-only`: a client component importing this fails `next build`.
 * - No session: nothing is persisted, refreshed or read from a URL; each
 *   call makes a fresh client for one request.
 * - Only allow-listed files may import it (admin-imports.test.ts): today
 *   the delete-account action; #12's rate refresher joins later.
 * - supabaseAdminConfig throws outside production and a local stack, so a
 *   preview can't use it even if a secret leaked into its env.
 */
import 'server-only'
import { createClient } from '@supabase/supabase-js'
import { supabaseAdminConfig } from '@/lib/deploy-env'

export function createAdminClient() {
  const { url, key } = supabaseAdminConfig(process.env)
  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
}
