/**
 * The entry point app code uses for the provider client. `server-only`
 * makes the Next build fail if a client component imports this file
 * (Next 16 handles the import itself; the npm package isn't needed,
 * verified with a build). provider.ts keeps its runtime window guard for
 * anything that bypasses the bundler, such as tests and scripts.
 */
import 'server-only'

export { fetchLatestRates, type ProviderSnapshot } from './provider'
