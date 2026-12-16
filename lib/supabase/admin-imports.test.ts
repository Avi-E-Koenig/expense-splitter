import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

/**
 * lib/supabase/admin.ts holds the secret key's client: pin who imports
 * it. Adding a file here is a review decision. #12's refresher route is
 * the only importer under app/api/ (docs/fx.md §0).
 */
const ALLOWED = [
  'app/api/fx/refresh/route.ts',
  'app/settings/delete-account/actions.ts',
]

const ROOT = join(__dirname, '..', '..')
const SKIP = new Set(['node_modules', '.next', '.git', 'test-results'])
const SOURCE = /\.(ts|tsx|mts|mjs|js|jsx)$/
// '@/lib/supabase/admin' or a relative path ending in supabase/admin.
const IMPORTS_ADMIN =
  /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)['"](?:@\/lib\/supabase\/admin|(?:\.{1,2}\/)+(?:lib\/)?(?:supabase\/)?admin)(?:\.ts)?['"]/

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* sources(path)
    else if (SOURCE.test(entry.name)) yield path
  }
}

it('only allow-listed files import the admin client', () => {
  const importers = [...sources(ROOT)]
    .map((path) => relative(ROOT, path).split('\\').join('/'))
    .filter((file) => file !== 'lib/supabase/admin-imports.test.ts')
    .filter((file) =>
      IMPORTS_ADMIN.test(readFileSync(join(ROOT, file), 'utf8')),
    )
    .sort()
  expect(importers).toEqual(ALLOWED)
})

it('catches the import spellings it is meant to', () => {
  for (const line of [
    "import { createAdminClient } from '@/lib/supabase/admin'",
    'import { createAdminClient } from "../../lib/supabase/admin"',
    "import { createAdminClient } from './admin'",
    "const m = await import('@/lib/supabase/admin')",
  ]) {
    expect(line).toMatch(IMPORTS_ADMIN)
  }
  expect("import { x } from '@/lib/supabase/admin-config'").not.toMatch(
    IMPORTS_ADMIN,
  )
})
