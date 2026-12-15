import { connection } from 'next/server'
import { health } from '@/lib/deploy-env'

// Read the environment per request, not at build time: Cache Components
// would otherwise prerender this response with the build machine's env.
export async function GET() {
  await connection()
  const { status, body } = health(process.env)
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  })
}
