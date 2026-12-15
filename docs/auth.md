# Auth plumbing (#17)

How app code talks to Supabase Auth. Production settings are in [m0-checklist.md](m0-checklist.md); the local stack mirrors them (`supabase/config.jsonc`: CAPTCHA, email confirmation, anonymous sign-in and manual linking on).

## Clients

Both use the publishable key only, so RLS applies. The session lives in cookies (`sb-<ref>-auth-token`), shared by browser and server.

| Where                                             | Import                                              | Notes                                                                                   |
| ------------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Client Components                                 | `createClient()` from `@/lib/supabase/browser`      | One instance per page                                                                   |
| Server Components, Server Actions, Route Handlers | `await createClient()` from `@/lib/supabase/server` | One per request. Server Components can read but not write cookies (the proxy refreshes) |

Who is signed in: `const { data } = await supabase.auth.getClaims()`; `data?.claims.sub` is the user id. Use `getClaims()` (verifies the JWT), never `getSession()` on the server.

Calling a database function: `const { data, error } = await supabase.rpc('function_name', { arg: value })`.

## CAPTCHA (Turnstile)

`<Turnstile onToken={setToken} action="guest" ref={turnstileRef} />` from `@/components/turnstile`. Pass the token to Auth, then reset (a token is single-use):

```ts
await supabase.auth.signInAnonymously({ options: { captchaToken: token } })
turnstileRef.current?.reset()
```

Without a token Auth answers 400 `captcha_failed`, locally too. Locally and in CI the site key is Cloudflare's always-pass test key (`.env.example`) and the stack's secret is the matching test secret; any API test can send the token `XXXX.DUMMY.TOKEN.XXXX`.

## Proxy and redirects

- `proxy.ts` (Next 16's name for middleware) refreshes the session on every page request. Visitors without a session cookie skip the Supabase call.
- Protected routes: add the prefix to `PROTECTED_PREFIXES` in `lib/auth/redirect.ts`. Signed-out visitors go to `/sign-in?next=<path>`.
- After sign-in, redirect with `safeNext(next)`: only a same-origin path passes, anything else becomes `/`.

## Email links: `/auth/callback`

The only redirect URL on the production allow-list. It accepts:

- `?code=…`: OAuth and PKCE email links opened in the same browser.
- `?token_hash=…&type=…`: email links that work on any device (`verifyOtp`).
- `?error=…`: Supabase reports a failure.

On success it redirects to `next` (recovery always goes to `/update-password`); on failure to `/sign-in?error=link`, never echoing Supabase's message.

## Tests

`e2e/auth-*.spec.ts` need a local stack: `E2E_SUPABASE=1`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `MAILPIT_URL` (from `npx supabase status -o env`). Without `E2E_SUPABASE=1` they skip; CI runs them in the "Local Supabase stack" job.
