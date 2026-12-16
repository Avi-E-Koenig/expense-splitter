import { connection } from 'next/server'
import { hasAdminConfig } from '@/lib/deploy-env'
import { FX_REFRESHER_LIVE } from '@/lib/features'
import { handleRefresh, type RefreshResponse } from '@/lib/fx/refresher'
import { fetchLatestRates } from '@/lib/fx/server'
import { createAdminClient } from '@/lib/supabase/admin'

// GET /api/fx/refresh: the Vercel cron (vercel.json, daily 01:00 UTC) or a
// manual run (docs/release.md). Everything that decides is in
// lib/fx/refresher.ts; this wires the real provider, the secret-key client
// and the launch switch. Outside the session proxy (proxy.ts matcher).
export async function GET(request: Request) {
  // Per request: never prerendered with the build machine's env.
  await connection()
  let result: RefreshResponse
  try {
    result = await handleRefresh(
      {
        authorization: request.headers.get('authorization'),
        check: new URL(request.url).searchParams.get('check') === '1',
      },
      {
        env: process.env,
        live: FX_REFRESHER_LIVE,
        hasAdminConfig,
        rpc: () => {
          const client = createAdminClient()
          return (name, args) => client.rpc(name, args)
        },
        fetchRates: () => fetchLatestRates('USD'),
        log: (line) => console.info(line),
      },
    )
  } catch {
    // Nothing of the error is logged or echoed: its text is not ours.
    console.error('fx-refresh: unexpected error')
    result = { status: 500, body: { result: 'error', step: 'unexpected' } }
  }
  const headers = { 'Cache-Control': 'no-store' }
  return result.body === null
    ? new Response(null, { status: result.status, headers })
    : Response.json(result.body, { status: result.status, headers })
}
