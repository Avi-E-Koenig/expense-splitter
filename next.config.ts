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

const nextConfig: NextConfig = {
  /* config options here */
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
