# Expense Splitter

Split expenses. Settle up. Stay friends. A full-stack group expense app for the [Frontend Mentor](https://www.frontendmentor.io) Expense splitter challenge (Guru, product challenge): Next.js App Router, Tailwind CSS v4, Supabase (Postgres, Auth, RLS) on Vercel.

> Work in progress. This README covers local development; the case study (architecture, decisions, trade-offs, AI collaboration) comes with the finished product.

## Requirements

- Node.js 24 (see `.nvmrc`; `nvm use`)
- Docker, running, for the local Supabase stack (on WSL: Docker Desktop with WSL integration enabled for your distro)

Everything else, including the Supabase CLI, is pinned in `package.json` and installed by `npm ci`.

## Getting started

```sh
npm ci
cp .env.example .env.local
npm run db:start        # local Supabase + Mailpit (first run pulls Docker images)
npm run db:status       # local URLs and keys for .env.local
npm run dev             # http://localhost:3000
```

Stop the stack with `npm run db:stop`; `npm run db:reset` recreates the local database from migrations and seed.

### Local ports

| Service              | URL                                                     |
| -------------------- | ------------------------------------------------------- |
| App (`next dev`)     | http://localhost:3000 (`npm run dev -- --port <n>`)     |
| Supabase API         | http://127.0.0.1:54321                                  |
| Postgres             | postgresql://postgres:postgres@127.0.0.1:54322/postgres |
| Supabase Studio      | http://127.0.0.1:54323                                  |
| Mailpit (test inbox) | http://127.0.0.1:54324                                  |
| E2E server           | http://localhost:3100 (`PORT=<n> npm run test:e2e`)     |

The Supabase ports come from `supabase/config.jsonc`. To run a second stack side by side, change them there (and `project_id`) in that checkout only.

## Scripts

| Script                                     | What it does                                           |
| ------------------------------------------ | ------------------------------------------------------ |
| `npm run dev`                              | Next.js dev server                                     |
| `npm run build` / `start`                  | Production build / serve it                            |
| `npm run lint`                             | ESLint                                                 |
| `npm run typecheck`                        | Route types (`next typegen`) + `tsc`                   |
| `npm test`                                 | Vitest unit and component tests                        |
| `npm run test:e2e`                         | Playwright + axe against a production build, 3 engines |
| `npm run test:db`                          | Database tests (TS-vs-SQL money parity); stack running |
| `npm run format[:check]`                   | Prettier                                               |
| `npm run db:start`/`stop`/`reset`/`status` | Local Supabase stack                                   |

First e2e run: `npx playwright install chromium firefox webkit`.

## Environment variables

`.env.example` is the local template. [`docs/env-inventory.md`](docs/env-inventory.md) lists every variable, dashboard setting and CI secret with its purpose and where it is set (names only, never values). Development and tests never need production credentials.

## Design tokens and theme

`starter/tokens.css` and `starter/tailwind.css` (from Frontend Mentor's brand kit) are imported unchanged by `app/globals.css`, so colours, type and spacing have one source. The theme follows the OS until the user toggles it; the choice is saved in `localStorage` and applied by a small inline script before first paint, so there is no flash of the wrong theme.

## CI

`.github/workflows/ci.yml` runs on every pull request: lint, typecheck, unit tests, format check and build; the Playwright + axe suite against the production build; and `npm run db:start` to prove the local Supabase stack and Mailpit come up from a fresh clone, then `npm run test:db` against it.

## Releases

Production (https://split.avi-koenig.dev) ships only through `.github/workflows/release.yml` on `main`: tests, migrate staging, smoke the candidate against staging, migrate production, deploy, smoke. Pull requests get Vercel previews that run on a separate staging Supabase project with no credentials. Order, safeguards and recovery: [`docs/release.md`](docs/release.md).
