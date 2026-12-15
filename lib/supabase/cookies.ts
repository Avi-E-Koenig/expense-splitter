import type { CookieOptions } from '@supabase/ssr'
import type { NextRequest, NextResponse } from 'next/server'

type Pending = { name: string; value: string; options: CookieOptions }

/**
 * Cookie methods for a Supabase client inside the proxy or a Route
 * Handler, where we build the response ourselves. Writes land on the
 * request (so the rest of this request sees the new session) and are
 * queued; apply() copies them, plus @supabase/ssr's cache headers, onto
 * whichever response is finally returned (a pass-through or a redirect).
 */
export function sessionCookies(request: NextRequest) {
  const pending: Pending[] = []
  const headers: Record<string, string> = {}
  return {
    methods: {
      getAll: () => request.cookies.getAll(),
      setAll(toSet: Pending[], cacheHeaders: Record<string, string>) {
        for (const cookie of toSet) {
          request.cookies.set(cookie.name, cookie.value)
          pending.push(cookie)
        }
        Object.assign(headers, cacheHeaders)
      },
    },
    /** `only`: apply just the queued cookies whose name passes. */
    apply<T extends NextResponse>(
      response: T,
      only: (name: string) => boolean = () => true,
    ): T {
      const writes = pending.filter(({ name }) => only(name))
      for (const { name, value, options } of writes) {
        response.cookies.set(name, value, options)
      }
      for (const [k, v] of Object.entries(headers)) response.headers.set(k, v)
      // A response that sets session cookies must never be cached and
      // served to someone else, whatever @supabase/ssr passed.
      if (writes.length)
        response.headers.set('Cache-Control', 'private, no-store')
      return response
    },
  }
}
