import type { NextRequest } from 'next/server'
import { updateSession } from '@/lib/supabase/proxy'

// Next 16 renamed middleware.ts to proxy.ts. Runs before every matched
// request: session refresh + protected-route redirect (#17).
export function proxy(request: NextRequest) {
  return updateSession(request)
}

export const config = {
  // Skip build assets, images, static files, the health check (it must
  // answer even when Supabase config is broken) and the auth callback
  // (it sets the session itself).
  matcher: [
    '/((?!_next/static|_next/image|api/health|auth/|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml|woff2?)$).*)',
  ],
}
