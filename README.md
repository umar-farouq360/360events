# 360Events

Nigerian event discovery, ticketing and double-entry financial operations.

pnpm workspace monorepo:

| Path | What |
| --- | --- |
| `apps/web` | React 19 + Vite SPA |
| `apps/api` | Fastify v5 API + pg-boss worker (Phase 3+) |
| `packages/shared` | `@360events/shared`: money math, DTO types, enums, Zod schemas, state machines |
| `docs/` | Business requirements and rules |

## Prerequisites

- Node.js 22.12+ (22 or 24 LTS)
- pnpm 10 (`corepack enable` picks the pinned version from `package.json`)
- Docker (local PostgreSQL)

## Getting started

```bash
pnpm install
cp .env.example .env          # fill in secrets as the phases need them
pnpm db:up                    # PostgreSQL 16 on :5432 (+ a separate test database)
pnpm dev                      # web on :3000, api on :4000
pnpm --filter @360events/api dev:worker   # background jobs (refunds, payouts, emails, reservation expiry)
```

## Scripts (run from the repo root)

| Command | Does |
| --- | --- |
| `pnpm dev` | web + api in parallel (`dev:web`, `dev:api` for one) |
| `pnpm build` | build every package |
| `pnpm lint` | typecheck every package (`tsc --noEmit`) |
| `pnpm test` | run every package's tests |
| `pnpm db:up` / `db:down` | start / stop local PostgreSQL |
| `pnpm db:generate` / `db:migrate` / `db:seed` | Drizzle |
| `pnpm --filter @360events/api dev:worker` | pg-boss worker: send-email, process-refund, disburse-payout, expire-reservation, sla-monitor, paystack-reconcile. Run it next to the API; in production it is its own service (`start:worker`). |

## Shared package

`@360events/shared` exports TypeScript source directly (no build step). Vite compiles it for the
web app, `tsx` runs it in API development, and `tsup` bundles it into the API for production.
Never put secrets or server-only logic in it: it is shipped to the browser.
