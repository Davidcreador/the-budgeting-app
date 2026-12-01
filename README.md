# The Budgeting App

A two-person (David and Pau) installable web app that replaces the paper notebook used for monthly budgeting.

- One salary payment a month in USD, converted to colones at the BAC San José compra rate.
- Expenses are split into two groups: paid on the 30th and paid on the 15th.
- Every add, edit and delete is recorded, with who and when, and can be undone.
- Extra income is kept apart from the salary base and rolls over month to month.

## What it does

- **Mes**: "Quedarían" (salary in colones minus salary-funded expenses, from the database views) on a
  card with a calm WebGPU background that turns warmer as little is left; the two pay dates with a
  paid circle per expense; Extra del mes; notes; close / reopen.
- Agregar / Editar gasto (paid, real amount, "Repetir cada mes"), Agregar extra, real exchange rate,
  Editar mes, Nuevo mes from the base expenses, Gastos base, Contra el mes anterior, Todos los meses.
- **Historial** with the old value crossed out, who and when, filters, Deshacer / Restaurar (redo too).
- Live updates between the two people ("Actualizado · Pau cambió …"), offline reading of the last
  loaded month (read-only, "Sin conexión · datos de …"), installable (PWA), Spanish (Costa Rica).

## Stack

- App: Effect UI (`@effect/ui`, `@effect/ui-kit`, vendored builds in `vendor/`), `effect` v4, Vite, TypeScript, own CSS
- Visual effects: `shaders` (WebGPU), always over a plain fallback; nothing animated with reduced motion
- Data and login: Supabase (Postgres, email link + 6-digit code, realtime), or LocalBackend (the same SQL on PGlite in the browser)
- Hosting: Cloudflare Pages (static build of `app/`)

## Layout

- `supabase/` database migrations, seed data and database tests
- `app/` the web app (see `app/README.md` for commands, structure and how each part works)
- `docs/data-model.md` the database: tables, rules, calculations, decisions
- `docs/SETUP.md` **for the owner**: connect Supabase, deploy to Cloudflare Pages, install on the phones, and the verification checklist
- `docs/evidence/` test-backed proof per feature and phase, with screenshots, and what is not proven yet
- `design-reference/` the approved screen designs

Build plan and roadmap: https://claude.ai/artifact/NtT1WHYcL5iJ9YHpPYTKQp
Screen designs: https://claude.ai/artifact/L1YBbjHG6QRtFAETdLvCHX

## Commands

From the repository root:

| Command | What |
| --- | --- |
| `npm run setup` | install (root and `app/`) |
| `npm test` | database tests (PGlite) |
| `npm run test:app` | Vitest: both backends, sign-in state machine, shader mood |
| `npm run test:e2e` | Playwright on the production build (system Chrome; `xvfb-run` if installed, for the WebGPU tests) |
| `npm run build` | type-check and production build into `app/dist` |
| `cd app && npm run dev` | the app at http://localhost:5173 (LocalBackend unless `app/.env.local` has the Supabase values) |

Without Supabase settings the app runs fully in the browser (LocalBackend) with two built-in users,
David and Pau. That is what the tests, screenshots and demo use.

## Connection status

**Live at https://theboringbudget.app** (1 Dec 2026).

- **Supabase** (project `vtvidtokmmpvktvzcnvx`): all 15 migrations applied and checked against their files, the
  12 base expenses seeded, the two household emails allowlisted and invited, public sign-ups off.
- **Cloudflare Pages** (project `theboringbudget`, production branch `main`, root `app/`, Node 22, the two
  `VITE_SUPABASE_*` build variables): custom domain `theboringbudget.app` with its DNS record.
- **Email**: sign-in emails go out through Resend from `entrar@theboringbudget.app` (Supabase custom SMTP);
  the domain's DKIM / SPF / DMARC records are in Cloudflare DNS.
- **Proven on the live site**: both people signed in by email link (request, email delivered through Resend,
  link opened, session created), one of them first through the invite link, and the access rules for a member, a non-member and a signed-out client.

Not proven yet: the 6-digit code, realtime between two devices,
offline on a phone, install on the phones, and builds starting by themselves on a push to `main` (every
deployment so far was started through the Cloudflare API). `docs/evidence/README.md` › "Live Supabase
project" and "Not proven here" have the details.
