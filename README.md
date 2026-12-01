# The Budgeting App

A two-person (David and Pau) installable web app that replaces the paper notebook used for monthly budgeting.

- One salary payment a month in USD, converted to colones at the BAC San José compra rate.
- Expenses are split into two groups: paid on the 30th and paid on the 15th.
- Every add, edit and delete is recorded, with who and when, and can be undone.
- Extra income is kept apart from the salary base and rolls over month to month.

## Stack

- App: Effect UI (`@effect/ui`, `@effect/ui-kit`), Vite, TypeScript
- Visual effects: `shaders` (WebGPU), with plain fallbacks
- Data and login: Supabase (Postgres, email-link auth, realtime)
- Hosting: Cloudflare Pages

## Layout

- `supabase/` database migrations, seed data and database tests
- `app/` the web app (see `app/README.md` for commands and structure)
- `docs/` data model, decisions and `docs/evidence/` (test-backed proof per feature)

Build plan and roadmap: https://claude.ai/artifact/NtT1WHYcL5iJ9YHpPYTKQp
Screen designs: https://claude.ai/artifact/L1YBbjHG6QRtFAETdLvCHX

## Commands

`npm run setup` (install), `npm test` (database), `npm run test:app` (backend contract),
`npm run test:e2e` (Playwright on the built app), `npm run build`.
