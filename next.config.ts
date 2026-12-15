import type { NextConfig } from 'next'
import { deployEnvProblems } from './lib/deploy-env'

// Fail a hosted build rather than ship a preview wired to production or
// holding a credential (#3). No-op outside Vercel.
const problems = deployEnvProblems(process.env)
if (problems.length) {
  throw new Error(
    `Deployment environment rejected:\n- ${problems.join('\n- ')}`,
  )
}

// Baseline headers on every response. A Content-Security-Policy (and with
// it frame-ancestors) is deferred until the app's script sources settle.
const SECURITY_HEADERS = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  {
    key: 'Permissions-Policy',
    value:
      'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()',
  },
]

const nextConfig: NextConfig = {
  /* config options here */
  async headers() {
    return [{ source: '/:path*', headers: SECURITY_HEADERS }]
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
}

export default nextConfig
