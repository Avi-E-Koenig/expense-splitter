import type { NextRequest } from 'next/server'
import { updateSession } from '@/lib/supabase/proxy'

// Next 16 renamed middleware.ts to proxy.ts. Runs before every matched
// request: session refresh + protected-route redirect (#17).
export function proxy(request: NextRequest) {
  return updateSession(request)
}

export const config = {
  // Skip build assets, images, static files, the health check (it must
  // answer even when Supabase config is broken), the FX refresher (#12:
  // a cron call with no session; it checks its own Bearer secret) and the
  // auth callback (a
  // Route Handler that writes its own cookies). /auth/confirm stays in:
  // its page reads the session with the read-only client, so the proxy
  // must have refreshed (and saved) it first. The generated link-preview
  // images (/opengraph-image, /twitter-image) are public and cacheable:
  // a request with session cookies must not refresh auth on them.
  matcher: [
    '/((?!_next/static|_next/image|api/health|api/fx/|auth/callback|favicon.ico|opengraph-image|twitter-image|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml|woff2?)$).*)',
  ],
}
