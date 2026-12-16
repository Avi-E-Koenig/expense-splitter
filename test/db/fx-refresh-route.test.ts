// The refresher end to end against the real RPCs (#12 step 2): the route's
// handleRefresh with supabase-js as service_role (the client the route
// builds) and the real provider client over a stubbed fetch. Proves the
// argument shapes the RPCs receive (ISO times, the rates object with USD
// in it) and that the DB's verdicts reach the response.
import { createClient } from '@supabase/supabase-js'
import { fetchLatestRates } from '@/lib/fx/provider'
import { handleRefresh, type RefreshDeps } from '@/lib/fx/refresher'
import { assertLocalApiUrl } from './local-url'
import { pool } from './pool'

const SECRET = 'route-test-secret'
const auth = { authorization: `Bearer ${SECRET}`, check: false }

async function reset() {
  await pool.query('delete from public.fx_snapshot_rates')
  await pool.query('delete from public.fx_snapshot_quarantine')
  await pool.query('delete from public.fx_snapshots')
  await pool.query(
    `update public.fx_refresh_state
        set lease_token = null, lease_until = null, last_attempt_at = null,
            last_success_at = null, failures = 0, breaker_until = null,
            last_error_code = null, month_key = null, attempts_month = 0`,
  )
}

async function dbNowSeconds(): Promise<number> {
  const { rows } = await pool.query<{ s: string }>(
    'select floor(extract(epoch from now()))::text as s',
  )
  return Number(rows[0]!.s)
}

function deps(fetchImpl: typeof fetch): RefreshDeps {
  const client = createClient(
    assertLocalApiUrl(process.env.API_URL),
    process.env.SERVICE_ROLE_KEY!,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    },
  )
  return {
    env: { CRON_SECRET: SECRET, CURRENCY_API_KEY: 'FAKEkey12345' },
    live: true,
    hasAdminConfig: () => true,
    rpc: () => (name, args) => client.rpc(name, args),
    fetchRates: () =>
      fetchLatestRates('USD', { apiKey: 'FAKEkey12345', fetch: fetchImpl }),
    log: () => {},
  }
}

const answer = (last: number) =>
  vi.fn(
    async () =>
      new Response(
        `{"result":"success","time_last_update_unix":${last},"time_next_update_unix":${last + 86400},"base_code":"USD","conversion_rates":{"USD":1,"EUR":0.9299,"JPY":161.7623,"XAF":610.12}}`,
      ),
  )

beforeEach(reset)
afterAll(reset)

it('refreshes, then skips (not due), and the read path serves the snapshot', async () => {
  const last = (await dbNowSeconds()) - 3600
  const fetchImpl = answer(last)
  expect(await handleRefresh(auth, deps(fetchImpl))).toEqual({
    status: 200,
    body: { result: 'refreshed', quotes: 2 },
  })
  const { rows } = await pool.query<{ quote: string; rate: string }>(
    `select quote, rate::text from public.fx_snapshot_rates order by quote`,
  )
  expect(rows).toEqual([
    { quote: 'EUR', rate: '0.9299' },
    { quote: 'JPY', rate: '161.7623' },
  ])

  // Not due (and cooling down): the DB says no, the provider isn't asked.
  expect(await handleRefresh(auth, deps(fetchImpl))).toEqual({
    status: 200,
    body: { result: 'skipped' },
  })
  expect(fetchImpl).toHaveBeenCalledTimes(1)
})

it('a quota answer opens the breaker in the DB', async () => {
  const quota = vi.fn(
    async () =>
      new Response('{"result":"error","error-type":"quota-reached"}', {
        status: 429,
      }),
  )
  expect(await handleRefresh(auth, deps(quota))).toEqual({
    status: 502,
    body: { result: 'failed', code: 'quota-reached', breaker: true },
  })
  const { rows } = await pool.query<{ open: boolean; code: string }>(
    `select breaker_until > now() + interval '23 hours' as open,
            last_error_code as code
       from public.fx_refresh_state`,
  )
  expect(rows[0]).toEqual({ open: true, code: 'quota-reached' })
})

it('the same snapshot again is refused by the DB and recorded as transient', async () => {
  const last = (await dbNowSeconds()) - 3600
  await handleRefresh(auth, deps(answer(last)))
  // Due again and out of cooldown, but the provider still has the old one.
  await pool.query(
    `update public.fx_snapshots
        set next_update_at = provider_updated_at + interval '1 minute'`,
  )
  await pool.query(
    `update public.fx_refresh_state
        set last_attempt_at = now() - interval '16 minutes'`,
  )
  expect(await handleRefresh(auth, deps(answer(last)))).toEqual({
    status: 502,
    body: { result: 'failed', code: 'SNAPSHOT_NOT_NEWER', breaker: false },
  })
})
