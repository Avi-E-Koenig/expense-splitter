import { connection } from 'next/server'
import { describeDeployEnv } from '@/lib/deploy-env'

// Read the environment per request, not at build time: Cache Components
// would otherwise prerender this response with the build machine's env.
export async function GET() {
  await connection()
  return Response.json(describeDeployEnv(process.env), {
    headers: { 'Cache-Control': 'no-store' },
  })
}
