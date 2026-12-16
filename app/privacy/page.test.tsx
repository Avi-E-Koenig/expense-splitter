import { render, screen, within } from '@testing-library/react'
import { afterEach, vi } from 'vitest'
import Privacy from './page'

// GOOGLE_SIGN_IN_LIVE (#18 part B): the page reads it at render.
let googleLive = false
vi.mock('@/lib/features', async (original) => ({
  ...(await original<typeof import('@/lib/features')>()),
  get GOOGLE_SIGN_IN_LIVE() {
    return googleLive
  },
}))
afterEach(() => {
  googleLive = false
  vi.unstubAllEnvs()
})
// Where Google can run: Vercel production with the secret (deploy-env's
// googleSignInAvailable). A throwaway test value, not a real secret.
const inProduction = () => {
  vi.stubEnv('VERCEL', '1')
  vi.stubEnv('VERCEL_ENV', 'production')
  vi.stubEnv('AUTH_FLOW_SECRET', 'test-auth-flow-secret-0123456789abcdef')
}

import { LAST_GROUP_MAX_AGE } from '@/lib/auth/last-group'

it('has a single h1', () => {
  render(<Privacy />)
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
})

// The topics the plan (§13) and Google's consent-screen review require.
it.each([
  /what we store/i,
  /guest/i,
  /browser storage/i,
  /google sign-in/i,
  /turnstile/i,
  /deleting your account/i,
  /who processes/i,
  /your requests/i,
  /contact/i,
])('has a section about %s', (name) => {
  render(<Privacy />)
  expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument()
})

it('says closing the browser does not delete guest data', () => {
  render(<Privacy />)
  expect(
    screen.getByText(/closing the browser does not delete/i),
  ).toBeInTheDocument()
})

it("links to Cloudflare's Turnstile privacy addendum", () => {
  render(<Privacy />)
  expect(
    screen.getByRole('link', { name: /turnstile privacy addendum/i }),
  ).toHaveAttribute(
    'href',
    'https://www.cloudflare.com/turnstile-privacy-policy/',
  )
})

const CONTACT = 'privacy@avi-koenig.dev'

it('names the operator and gives a private contact address', () => {
  render(<Privacy />)
  expect(screen.getAllByText(/avi e\. koenig/i).length).toBeGreaterThan(0)
  for (const link of screen.getAllByRole('link', { name: CONTACT }))
    expect(link).toHaveAttribute('href', `mailto:${CONTACT}`)
  expect(screen.queryByRole('link', { name: /github/i })).toBeNull()
})

// #28: deletion is self-service for accounts; the page says what goes,
// what stays in other people's groups and why, and what guests can do.
it('describes self-service deletion from settings', () => {
  render(<Privacy />)
  const del = section(/deleting your account/i)
  expect(del).not.toHaveTextContent(/planned/i)
  expect(del).toHaveTextContent(/settings/i)
  expect(
    within(del).getByRole('link', { name: /delete your account/i }),
  ).toHaveAttribute('href', '/settings/delete-account')
  expect(del).toHaveTextContent(/sign in again/i)
})

it('says what deletion removes and what it keeps, and why', () => {
  render(<Privacy />)
  const del = section(/deleting your account/i)
  expect(del).toHaveTextContent(/email address/i)
  expect(del).toHaveTextContent(/your name stays/i)
  expect(del).toHaveTextContent(/still add up/i)
  expect(del).toHaveTextContent(/passes to/i)
  expect(del).toHaveTextContent(/even if.*not settled/i)
})

// GPT #7 on #115: only what's deployed, and the SQL's successor rule.
it('promises no deleted-account marker; the successor rule matches the SQL', () => {
  render(<Privacy />)
  const del = section(/deleting your account/i)
  expect(del).not.toHaveTextContent(/marked as a deleted account/i)
  expect(del).toHaveTextContent(/joined it first/i)
  expect(del).toHaveTextContent(/still in the group/i)
  expect(del).toHaveTextContent(/not a guest/i)
})

it('keeps guest deletion on request', () => {
  render(<Privacy />)
  const del = section(/deleting your account/i)
  expect(del).toHaveTextContent(/guest/i)
  expect(del).toHaveTextContent(/on request/i)
  expect(del).toHaveTextContent(CONTACT)
})

// GDPR Art. 13: legal bases, retention, rights, complaint.
it('gives a legal basis for each purpose', () => {
  render(<Privacy />)
  const bases = section(/legal bases/i)
  expect(bases).toHaveTextContent(/contract/i)
  expect(bases).toHaveTextContent(/legitimate interests/i)
})

it('says how long each kind of data is kept', () => {
  render(<Privacy />)
  const keep = section(/how long we keep/i)
  for (const kind of [/account/i, /guest/i, /shared records/i, /logs/i])
    expect(keep).toHaveTextContent(kind)
})

it('lists every data-subject right and the right to complain', () => {
  render(<Privacy />)
  const rights = section(/your requests/i)
  for (const right of [
    /access/i,
    /correct/i,
    /delet/i,
    /restrict/i,
    /object/i,
    /portab/i,
    /complain/i,
    /supervisory authority/i,
  ])
    expect(rights).toHaveTextContent(right)
})

it('warns guests not to enter real financial information', () => {
  render(<Privacy />)
  expect(
    screen.getByText(/don.t enter sensitive or real financial/i),
  ).toBeInTheDocument()
})

it('makes no absolute tracking claim', () => {
  const { container } = render(<Privacy />)
  expect(container).not.toHaveTextContent(/no tracking/i)
  expect(container).not.toHaveTextContent(/only receives what it needs/i)
})

const section = (name: RegExp) =>
  screen.getByRole('heading', { level: 2, name }).closest('section')!

// #21 live check: the guest and storage claims must match the code on main.
it('says guest access lasts as long as the sign-in cookie', () => {
  render(<Privacy />)
  const guest = section(/guest mode/i)
  expect(guest).toHaveTextContent(/sign-in cookie/i)
  expect(guest).toHaveTextContent(/start a new demo/i)
  expect(guest).not.toHaveTextContent(/browser session ends/i)
})

it('says what guests add is stored (save_expense lets guests write)', () => {
  render(<Privacy />)
  const guest = section(/guest mode/i)
  expect(guest).toHaveTextContent(/anything you add .* is stored/i)
  expect(guest).not.toHaveTextContent(/view-only/i)
})

it('separates the rolling cookie lifetime from how long a session is valid', () => {
  render(<Privacy />)
  const storage = section(/browser storage/i)
  expect(storage).toHaveTextContent(/400 days after it was last (set|renewed)/i)
  expect(storage).toHaveTextContent(/session can end sooner/i)
})

// #51: the last-visited group cookie, as the route sets it.
it('discloses the last-group cookie: purpose, 180 days, kept on sign-out', () => {
  render(<Privacy />)
  const storage = section(/browser storage/i)
  expect(storage).toHaveTextContent(/last-visited group/i)
  expect(storage).toHaveTextContent(/180 days/i)
  expect(storage).toHaveTextContent(/stays when you sign out/i)
  expect(LAST_GROUP_MAX_AGE).toBe(180 * 24 * 60 * 60)
})

it('describes the demo marker as choosing the button the demo page offers', () => {
  render(<Privacy />)
  const storage = section(/browser storage/i)
  expect(storage).toHaveTextContent(/demo marker/i)
  expect(storage).toHaveTextContent(/continue/i)
  expect(storage).not.toHaveTextContent(/keeps your guest progress/i)
})

// Google is enabled in Supabase (docs/m0-checklist.md batch B); only the
// in-app button is pending (#17). Automatic rates are planned (#12).
it('describes Google sign-in as enabled, with only the button pending', () => {
  render(<Privacy />)
  const google = section(/google sign-in/i)
  expect(google).toHaveTextContent(/switched on/i)
  expect(google).toHaveTextContent(/button (isn.t|is not) in the app yet/i)
  const entry = [...section(/who processes/i).querySelectorAll('li')].find(
    (li) => /^google:/i.test(li.textContent ?? ''),
  )
  expect(entry).toHaveTextContent(/sign-in, if you use it\.$/i)
})

it('marks automatic exchange rates as planned', () => {
  render(<Privacy />)
  expect(section(/who processes/i)).toHaveTextContent(
    /exchangerate-api.*planned|planned.*exchangerate-api/i,
  )
})

it('lists only the account fields sign-up collects', () => {
  render(<Privacy />)
  expect(section(/what we store/i)).not.toHaveTextContent(
    /display name you choose/i,
  )
})

it('names every form Turnstile protects', () => {
  render(<Privacy />)
  const turnstile = section(/turnstile/i)
  for (const form of [
    /guest session/i,
    /signing up/i,
    /signing in/i,
    /resetting a password/i,
  ])
    expect(turnstile).toHaveTextContent(form)
})

// Review round 2 (#63).
it('makes revoking the replaced demo session best effort', () => {
  render(<Privacy />)
  const text = `${section(/guest mode/i).textContent} ${section(/browser storage/i).textContent}`
  expect(text).toMatch(/best.effort/i)
  expect(text).toMatch(/replace/i)
  expect(text).not.toMatch(/ends the earlier session/i)
  expect(text).not.toMatch(/makes the cookie useless/i)
})

it('says how a guest keeps the demo (#18), and that Google linking is not in the app yet', () => {
  render(<Privacy />)
  const guest = section(/guest mode/i)
  expect(guest).toHaveTextContent(/Save your demo/)
  expect(guest).toHaveTextContent(/under the same account/i)
  expect(guest).toHaveTextContent(/never merged/i)
  expect(guest).not.toHaveTextContent(/through the app yet/i)
  expect(section(/google sign-in/i)).toHaveTextContent(/through the app yet/i)
})

// #18 part B: once the flag is on, the section says what the button and
// a guest's link do, and that a taken Google account is never merged.
it('with Google live, describes sign-in and saving a demo with Google', () => {
  googleLive = true
  inProduction()
  render(<Privacy />)
  const google = section(/google sign-in/i)
  expect(google).not.toHaveTextContent(/isn.t in the app yet/i)
  expect(google).not.toHaveTextContent(/through the app yet/i)
  expect(google).toHaveTextContent(/sign in with google/i)
  expect(google).toHaveTextContent(/email address and basic profile/i)
  expect(google).toHaveTextContent(/Save with Google/)
  expect(google).toHaveTextContent(/under the same account/i)
  expect(google).toHaveTextContent(/never merged/i)
  expect(section(/guest mode/i)).toHaveTextContent(/save it with google/i)
})

// Review round 3: a preview holds no AUTH_FLOW_SECRET, so it never
// advertises Google, flag on or not.
it.each([
  ['a preview', { VERCEL: '1', VERCEL_ENV: 'preview' }],
  [
    'production without the secret',
    { VERCEL: '1', VERCEL_ENV: 'production', AUTH_FLOW_SECRET: '' },
  ],
])(
  'with the flag on but on %s, Google is described as not in the app yet',
  (_n, env) => {
    googleLive = true
    inProduction()
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
    render(<Privacy />)
    const google = section(/google sign-in/i)
    expect(google).toHaveTextContent(/through the app yet/i)
    expect(google).not.toHaveTextContent(/Save with Google/)
  },
)

it('keeps guest records until deleted after a verified request', () => {
  render(<Privacy />)
  const keep = section(/how long we keep/i)
  expect(keep).toHaveTextContent(/after a verified request/i)
  expect(keep).not.toHaveTextContent(/until you ask us to delete one/i)
})

it('gives the providers’ log retention periods and links their schedules', () => {
  render(<Privacy />)
  const keep = section(/how long we keep/i)
  expect(keep).toHaveTextContent(/1 day/i)
  expect(keep).toHaveTextContent(/24 hours/i)
  expect(keep).toHaveTextContent(/1 hour/i)
  const hrefs = [...keep.querySelectorAll('a')].map((a) =>
    a.getAttribute('href'),
  )
  expect(hrefs).toEqual(
    expect.arrayContaining([
      'https://supabase.com/pricing',
      'https://vercel.com/docs/limits',
    ]),
  )
})

// Avi's answers (#63 round 3): hosting regions, transfers, guest retention.
it('states where data is hosted, matching vercel.json', async () => {
  const { regions } = (await import('../../vercel.json')).default as {
    regions: string[]
  }
  expect(regions).toEqual(['dub1'])
  render(<Privacy />)
  const where = section(/where your data is/i)
  expect(where).toHaveTextContent(/ireland/i)
  expect(where).toHaveTextContent(/dublin/i)
  expect(where).toHaveTextContent(/global/i)
})

it('names each processor that may transfer data outside the EU, with a linked source', () => {
  render(<Privacy />)
  const transfers = section(/transfers outside the eu/i)
  for (const name of [
    /vercel/i,
    /supabase/i,
    /forward email/i,
    /cloudflare/i,
    /google/i,
  ])
    expect(transfers).toHaveTextContent(name)
  const hrefs = [...transfers.querySelectorAll('a')].map((a) =>
    a.getAttribute('href'),
  )
  expect(hrefs).toEqual(
    expect.arrayContaining([
      'https://vercel.com/legal/privacy-notice',
      'https://supabase.com/legal/dpa',
      'https://forwardemail.net/en/dpa',
      'https://www.cloudflare.com/cloudflare-customer-dpa/',
      'https://policies.google.com/privacy/frameworks',
    ]),
  )
})

it('keeps guest data until a verified deletion request or shutdown', () => {
  render(<Privacy />)
  const keep = section(/how long we keep/i)
  expect(keep).toHaveTextContent(/shut down/i)
  expect(keep).not.toHaveTextContent(/plan to set a retention period/i)
})

// Review round 3 wording (#63).
it('says application functions run in Dublin and the routing layer may not', () => {
  render(<Privacy />)
  const where = section(/where your data is/i)
  expect(where).toHaveTextContent(/application functions run .*dublin/i)
  expect(where).toHaveTextContent(/session cookie/i)
  expect(where).toHaveTextContent(/outside the eu/i)
  expect(where).not.toHaveTextContent(/server code/i)
})

it('describes Forward Email and Google safeguards as the providers’ own statements', () => {
  render(<Privacy />)
  const transfers = section(/transfers outside the eu/i)
  expect(transfers).toHaveTextContent(
    /forward email.s published .*provides for/i,
  )
  expect(transfers).toHaveTextContent(/google states it relies on/i)
  const hrefs = [...transfers.querySelectorAll('a')].map((a) =>
    a.getAttribute('href'),
  )
  expect(hrefs).toContain('https://policies.google.com/privacy/frameworks')
  expect(hrefs).not.toContain('https://business.safety.google/processorterms/')
})

it('has a canonical URL and keeps the site-wide preview fields', async () => {
  const { metadata } = await import('./page')
  expect(metadata.alternates).toEqual({ canonical: '/privacy' })
  expect(metadata.openGraph).toMatchObject({
    url: '/privacy',
    siteName: 'Expense Splitter',
  })
})
