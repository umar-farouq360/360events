# Repository Guidelines

## Project Structure & Module Organization

This repository is a pnpm workspace monorepo. `apps/web` contains the React 19/Vite browser app; its components, services, and styles live under `src/`. `apps/api` contains the Fastify API, database schema and Drizzle migrations under `src/db` and `drizzle/`, plus route and provider modules. `packages/shared/src` holds browser-safe shared types, schemas, money helpers, and state machines. Business rules and requirements are in `docs/`. Keep server secrets and server-only code out of `packages/shared`, which is bundled for the browser.

## Build, Test, and Development Commands

Use Node.js 22.12+ and pnpm 10. From the repository root:

- `pnpm install` installs workspace dependencies.
- `pnpm dev` starts web and API together; `pnpm dev:web` or `pnpm dev:api` starts one app.
- `pnpm build` builds all packages; `pnpm lint` typechecks all packages.
- `pnpm test` runs package tests (Vitest in API and shared code).
- `pnpm db:up` starts local PostgreSQL; `pnpm db:migrate` and `pnpm db:seed` apply migrations and seed data.

## Coding Style & Naming Conventions

Write TypeScript using the existing patterns and strict compiler settings. Use two spaces for indentation, semicolons, and single quotes where consistent with nearby files. Use PascalCase for React components and types, camelCase for functions and variables, and descriptive `.test.ts` filenames for tests. Keep shared exports focused and browser-safe. Run `pnpm lint` after code changes.

## Testing Guidelines

API and shared package tests use Vitest; place tests beside the code they cover and name them `*.test.ts`. Run `pnpm test` for the full suite, or `pnpm --filter @360events/api test` / `pnpm --filter @360events/shared test` for a package. Add tests for behavior changes, especially validation, money calculations, state transitions, and API flows.

## Commit & Pull Request Guidelines

Recent commits follow Conventional Commit style, often scoped, for example `feat(api): ...` and `feat(api): Phase 3 - ...`. Use a concise imperative subject with an appropriate type and optional scope. Pull requests should explain the change and its motivation, link related issues, list verification commands, and include screenshots for visible web UI changes. Call out database migrations or configuration changes clearly.

## Security & Configuration

Use `.env.example` as the configuration reference and keep credentials in local environment files, never in commits. Start PostgreSQL with Docker for local API and database work; review migration changes alongside schema changes.
