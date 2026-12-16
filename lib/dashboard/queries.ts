/**
 * The dashboard's reads for the app: read.ts with the request's Supabase
 * client (the signed-in user; RLS applies). Server-only: the Next build
 * fails if a client component imports this file.
 *
 * `cache()` dedupes per request, so the layout (group list), the page and
 * generateMetadata share one round of queries.
 */
import 'server-only'
export * from './loaders'
