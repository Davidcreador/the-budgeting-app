# Setup for the owner: connecting the real services

This is the step-by-step list for putting Presupuesto on a real Supabase project and on
Cloudflare Pages. Everything in the repository was built and tested on a machine that could
not reach Supabase, Cloudflare or a real phone; the last section ("Verification checklist")
turns everything that could not be proven there into checks you can tick.

Nothing secret is in the repository. Put real values only in the Supabase / Cloudflare
dashboards and in `app/.env.local` (ignored by git). Placeholders below look like `<this>`.

Contents:

1. [What you need](#1-what-you-need)
2. [Create the Supabase project](#2-create-the-supabase-project)
3. [Apply the migrations](#3-apply-the-migrations)
4. [Load the seed (base expenses)](#4-load-the-seed-base-expenses)
5. [Allowlist the two emails](#5-allowlist-the-two-emails)
6. [Auth settings](#6-auth-settings)
7. [Realtime for `changes`](#7-realtime-for-changes)
8. [Run the app locally against Supabase](#8-run-the-app-locally-against-supabase)
9. [Deploy to Cloudflare Pages](#9-deploy-to-cloudflare-pages)
10. [Install on iPhone and Android](#10-install-on-iphone-and-android)
11. [The first real month](#11-the-first-real-month)
12. [Verification checklist](#12-verification-checklist)
13. [Effect UI: vendored builds and the upstream snapshot](#13-effect-ui-vendored-builds-and-the-upstream-snapshot)
14. [Rolling out notes as paper notes (an existing project)](#14-rolling-out-notes-as-paper-notes-an-existing-project)

---

## 1. What you need

- Node.js 22 and npm (`node --version`).
- A Supabase account (free plan is enough) and, for the CLI path, the Supabase CLI
  (`npm install -g supabase` or `brew install supabase/tap/supabase`).
- A Cloudflare account (Pages is free) and this repository on GitHub (or `wrangler` for direct uploads).
- The two email addresses that will sign in (David's and Pau's).

From the repository root, once:

```sh
npm run setup        # installs the root (database tests) and app/ dependencies
npm test             # database tests on PGlite: should pass before you touch Supabase
```

## 2. Create the Supabase project

1. supabase.com › New project. Pick a region close to Costa Rica (for example `us-east-1`).
   Save the database password in your password manager.
2. Project Settings › API (or "Connect" › App frameworks): note
   - the **Project URL** (`https://<project-ref>.supabase.co`), and
   - the **publishable key** (`sb_publishable_...`; on older projects the `anon` public key works the same way).
   Never use the `service_role` / secret key in the app.

## 3. Apply the migrations

The schema is the SQL files in `supabase/migrations/`, applied **in file-name order**
(they are prefixed with a timestamp). Do not edit them; later changes are new files.

### Option A: Supabase CLI (recommended)

```sh
cd <path-to-repo>
supabase login                                # opens the browser once
supabase link --project-ref <project-ref>     # asks for the database password
supabase db push                              # applies every file in supabase/migrations, in order
```

`supabase db push` records what it applied, so running it again later only applies new files.

### Option B: SQL editor (no CLI)

Dashboard › SQL Editor › New query. For each file below, in this order, paste its whole
content and press **Run**. Wait for "Success" before the next one.

```text
supabase/migrations/20261130000100_tables.sql
supabase/migrations/20261130000200_rules.sql
supabase/migrations/20261130000300_auth_and_rls.sql
supabase/migrations/20261130000400_calculations.sql
supabase/migrations/20261201000100_remaining_actual_rate.sql
supabase/migrations/20261201000200_base_sync.sql
supabase/migrations/20261201000300_actual_only_when_paid.sql
supabase/migrations/20261201000400_email_allowlist.sql
supabase/migrations/20261201000500_undo.sql
supabase/migrations/20261201000600_history.sql
supabase/migrations/20261201000700_app_reads_and_writes.sql
supabase/migrations/20261201000800_month_summary_details.sql
supabase/migrations/20261201000900_realtime.sql
supabase/migrations/20261202000100_update_month_details.sql
supabase/migrations/20261203000100_history_tx_and_base_tools.sql
supabase/migrations/20261204000100_groceries.sql
supabase/migrations/20261205000100_grocery_notes.sql
supabase/migrations/20261208000100_notes.sql
```

(If a later version of the repository adds files, run those too, in name order.) If you mix
the two options later, the CLI will not know about files you ran by hand; pick one.

## 4. Load the seed (base expenses)

`supabase/seed.sql` adds the twelve base expenses from the notebook (no users, no months).
Run it **once**:

- CLI: `supabase db push --include-seed` (on the first push), or
- SQL editor: paste `supabase/seed.sql` and Run.

Check: Table Editor › `base_expenses` shows 12 rows.

## 5. Allowlist the two emails

Only addresses in `public.allowed_emails` get a household profile (and with it, any access).
In the SQL editor, run this single statement with the real addresses:

```sql
insert into public.allowed_emails (email, name) values ('<david-email>', 'David'), ('<pau-email>', 'Pau');
```

Do this **before** the first sign-in. If someone signed in before being allowlisted, they have
no profile; fix it with (once per person):

```sql
insert into public.profiles (id, name) select id, '<Name>' from auth.users where lower(email) = lower('<email>');
```

## 6. Auth settings

Dashboard › Authentication:

1. **Sign In / Providers › Email**: enabled. "Confirm email" on.
2. **Sign-ups**: turn **off** "Allow new users to sign up". The app never creates users
   (`shouldCreateUser: false`), so only invited users can sign in. The allowlist (step 5) is the
   second lock: even an account that exists gets no data without being on it.
3. **Users › Invite user**: invite `<david-email>` and `<pau-email>`. (Each gets an invite
   email; accepting it is enough, no password is used.)
4. **Emails › Templates › Magic Link**: make sure the template contains both the link and the
   6-digit code, for example:

   ```html
   <h2>Entrar a Presupuesto</h2>
   <p><a href="{{ .ConfirmationURL }}">Entrar</a></p>
   <p>O escriba este código en la app: <strong>{{ .Token }}</strong></p>
   ```

   The code matters on phones: inside the installed app a link opens the browser instead.
5. **URL Configuration**:
   - Site URL: your production address, e.g. `https://<your-project>.pages.dev` (or your domain).
   - Redirect URLs (add each):
     - `http://localhost:5173/**` (local `npm run dev`)
     - `http://localhost:4173/**` (local `npm run preview`)
     - `https://<your-project>.pages.dev/**`
     - `https://*.<your-project>.pages.dev/**` (Cloudflare preview deployments, optional)
6. Rate limits (Authentication › Rate Limits): the defaults are fine. The app tells the person
   to wait when Supabase refuses for too many emails.
7. **Needed for real use**: Authentication › Emails › SMTP Settings with your own email provider.
   Supabase's built-in sender allows about two emails per hour for the whole project: two invites use
   it up and the next "Enviar enlace" is refused (the app says "Se pidieron demasiados correos
   seguidos"). The live project uses Resend: host `smtp.resend.com`, port `465`, username `resend`,
   password = a Resend API key with sending access, sender `entrar@<your-domain>`. Add the domain in
   Resend first and create the DNS records it lists (DKIM, SPF, return path). Then check
   Authentication › Rate Limits › emails per hour.
8. Invites (step 3) are sent with the provider configured **at that moment**: send them after step 7.
   The invite link returns to the app with the session in the address (`#access_token=…`); the app
   signs in from it (`src/pwa/authRedirect.ts`).

What a person sees: email → "Enviar enlace" → "Si <correo> tiene acceso, le llegó un correo…"
(the same text whether or not the address is allowed, so the screen never reveals who has an
account) → link or 6-digit code → the month.

## 7. Realtime for `changes`

Migration `20261201000900_realtime.sql` adds `public.changes` to the `supabase_realtime`
publication. Check it: Database › Publications › `supabase_realtime` lists `changes` (or
Table Editor › `changes` › "Realtime" is on). If not, run:

```sql
alter publication supabase_realtime add table public.changes;
```

Realtime respects RLS: each person only receives changes they may read.

## 8. Run the app locally against Supabase

```sh
cd app
cp .env.example .env.local
# edit .env.local:
#   VITE_SUPABASE_URL=https://<project-ref>.supabase.co
#   VITE_SUPABASE_PUBLISHABLE_KEY=<publishable key>
npm run dev            # http://localhost:5173
```

With both values set, the app uses Supabase. Without them (or with `?local=1` in the address)
it uses the in-browser demo database (LocalBackend) instead.

## 9. Deploy to Cloudflare Pages

### With Git (recommended)

Dashboard › Workers & Pages › Create › Pages › Connect to Git › this repository. Settings:

| Setting | Value |
| --- | --- |
| Production branch | the branch you deploy (e.g. `main` after merging `build-app`) |
| Framework preset | None |
| Root directory | `app` |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Environment variables (Production and Preview) | `NODE_VERSION` = `22`, `VITE_SUPABASE_URL` = `https://<project-ref>.supabase.co`, `VITE_SUPABASE_PUBLISHABLE_KEY` = `<publishable key>` |

Notes:

- The build reads `../vendor/*.tgz` (Effect UI) and `../supabase/*.sql` (the local demo
  database), so the whole repository must be cloned (Pages does), with `app` as root directory.
- `app/.nvmrc` also says Node 22. There is deliberately no `app/wrangler.toml`: with one, Pages reads build
  variables from that file and ignores the ones set on the project, and the app silently builds in local
  (demo) mode.
- Routing uses `#/...` addresses, so no rewrite rules (`_redirects`) are needed: every page is `index.html`.
- `app/public/_headers` (copied to `dist/_headers`) makes the service worker (`sw.js`,
  `workbox-*.js`), `manifest.webmanifest` and `index.html` always revalidate (`no-cache`), so an
  installed app picks up new versions; hashed files under `/assets/` are cached for a year.
- The `VITE_` values are public by design (they end up in the JavaScript). Security comes from
  RLS, the allowlist and invite-only sign-up.

### Deploying from the command line (with a cache purge)

`scripts/deploy.sh` starts a production deployment through the Cloudflare API, waits for it, purges the
site's cache and checks that every script the page asks for is served as a script:

```sh
CLOUDFLARE_ACCOUNT_ID=<account id> CLOUDFLARE_ZONE_ID=<zone id> CLOUDFLARE_API_TOKEN=<token> sh scripts/deploy.sh
```

The token needs *Pages: Edit* and *Zone > Cache Purge*. The purge matters: in the seconds after a deployment a
new file under `/assets/` may not be available yet, a request for it then gets the HTML fallback page, and the
one-year rule for `/assets/*` keeps that HTML in Cloudflare's cache under the script's address (the app stays
on "Cargando…"). If a deployment is ever started another way (the dashboard's "Retry deployment", or a push once
automatic deployments work), purge afterwards: dashboard › the domain › Caching › Configuration › Purge Everything.

### Without Git (direct upload)

```sh
cd app
VITE_SUPABASE_URL=https://<project-ref>.supabase.co VITE_SUPABASE_PUBLISHABLE_KEY=<publishable key> npm run build
npx wrangler login
npx wrangler pages deploy dist --project-name <your-project>
```

After the first deploy, add the `pages.dev` address to Supabase's Site URL / Redirect URLs (step 6.5).

## 10. Install on iPhone and Android

- **iPhone (Safari)**: open the address › Share › "Agregar a inicio" (Add to Home Screen) › Agregar.
- **Android (Chrome)**: open the address › the app shows "Instalar" (or menu ⋮ › "Instalar aplicación").
- Open it from the home screen and sign in there with the **6-digit code** (a link from the
  email would open the browser, not the installed app).

## 11. The first real month

1. Sign in (David). The app is empty: "Todavía no hay ningún mes" › **Nuevo mes**.
2. Mes: e.g. `2026-12`; Salario (USD): the salary; Tipo de cambio BAC: the BAC compra rate of
   the day; check the pay dates; untick base expenses that do not apply this month; Crear mes.
3. On the Mes screen, check "Quedarían" against the notebook.
4. During the month: tap the circle when something is paid; "Agregar gasto" for one-offs
   ("Repetir cada mes" makes it a base expense); "Agregar extra" for income outside the salary.
5. On payday: "Anotar tipo de cambio real" with the real rate; "Quedarían" switches to it.
6. Pau signs in on the other phone: David's screen shows "Actualizado · Pau …" when Pau changes something.
7. At the end: "Cerrar mes". It can be reopened; both are in the Historial.

## 12. Verification checklist

These are the things that could **not** be proven on the build machine (see
`docs/evidence/README.md` › "Not proven here"). Tick each on the real project.

Database and Supabase CLI
- [ ] `supabase db push` (or the SQL editor sequence) applies all migrations without errors.
- [ ] `base_expenses` has 12 rows after the seed; `allowed_emails` has your 2 rows.
- [ ] Database › Publications › `supabase_realtime` includes `changes`.

Sign-in (Supabase Auth)
- [ ] "Enviar enlace" with David's email: an email arrives with a link **and** a 6-digit code.
- [ ] The link opens the app signed in as David (redirect URL accepted, `?code=` exchanged).
- [ ] The 6-digit code signs in inside the installed app.
- [ ] An address that is not invited shows the same "Si … tiene acceso" message and gets no email.
- [ ] An old link (used twice, or after an hour) opens the sign-in screen with "El enlace venció o ya se usó".
- [ ] A wrong code says "El código no es correcto…".
- [ ] Many "Enviar enlace" in a row eventually show "Se pidieron demasiados correos seguidos…".
- [ ] Closing and reopening the app keeps you signed in; "Salir" signs out (and a reload stays signed out).
- [ ] An invited address that is not on the allowlist signs in but sees "Su cuenta no tiene acceso a este presupuesto."

Data through PostgREST and RLS
- [ ] Nuevo mes creates the month; the numbers match the notebook (and the SQL: `select * from month_summary`).
- [ ] Paid circle, Agregar gasto, Editar gasto, Agregar extra, Tipo de cambio real, Editar mes save; a note is added on the Mes board (see section 14 for the notes checklist).
- [ ] Historial shows each change with the right name and time; Deshacer and Restaurar work.
- [ ] Gastos base: editing one reports "Se actualizaron n gastos…".
- [ ] Cerrar mes / Reabrir mes work and both appear in the Historial.
- [ ] Signed out, `https://<project-ref>.supabase.co/rest/v1/months` with only the publishable key returns `[]`.

Realtime between the two phones
- [ ] With the same month open on both phones, a change on one appears on the other within a few seconds, without reloading, with "Actualizado · <name> …".
- [ ] Turn one phone's network off for a minute and on again: changes made meanwhile appear after it reconnects.

Offline
- [ ] Open the month once online, turn on airplane mode, reopen the installed app: the month opens with "Sin conexión · datos de <hora>".
- [ ] While offline, controls are disabled and a save shows "Sin conexión: … No se guardó ningún cambio"; nothing appears in the Historial afterwards.
- [ ] Back online, the banner disappears after the next load.

Install and shader (real devices)
- [ ] iPhone: Agregar a inicio works; the app opens full screen with the green icon.
- [ ] Android: the "Instalar" button (browser prompt) installs the app.
- [ ] On a phone or computer with WebGPU (recent Chrome / Edge, Safari 26+), the "Quedarían" card has a slow moving background: green with plenty left, warmer when little is left, red-plum when negative; text stays easy to read.
- [ ] With "Reduce motion" on (iOS: Accessibility › Motion; Android: Remove animations), the card is plain green.
- [ ] "Sí, cerrar mes" plays a short ring effect over the card (WebGPU devices only), and the month is closed even if you leave the screen at once.

Hosting
- [ ] `https://<your-project>.pages.dev/sw.js` and `/manifest.webmanifest` answer with `Cache-Control: no-cache`; `/assets/*.js` with `max-age=31536000, immutable`.
- [ ] After a new deploy, the installed app shows the new version on the next open (or the one after).

## 13. Effect UI: vendored builds and the upstream snapshot

`vendor/effect-ui-0.0.0.tgz` and `vendor/effect-ui-kit-0.0.0.tgz` are `@effect/ui` and
`@effect/ui-kit` built from source at github.com/Effect-TS/ui commit
`9a74c8278e18ceea2ef0aa153d1b78fb69a8694a` (short `9a74c82`, MIT), because the build machine
could not reach the snapshot registry. They were added in commit `4fe5dc0`. To reproduce them:

```sh
git clone https://github.com/Effect-TS/ui && cd ui && git checkout 9a74c82
pnpm install
pnpm build                                  # tsc -b + each package's build
(cd packages/ui && pnpm pack)               # -> effect-ui-0.0.0.tgz
(cd packages/ui-kit && pnpm pack)           # -> effect-ui-kit-0.0.0.tgz
```

(The repository's own snapshot workflow additionally sets `stripInternal: true` and runs
`pnpm codemod` before building; the vendored files were not checked byte for byte against it.)

To switch to the upstream snapshot builds of the **same commit** once your machine can reach
pkg.pr.new, edit `app/package.json`:

```jsonc
"dependencies": {
  "@effect/ui": "https://pkg.pr.new/Effect-TS/ui/@effect/ui@9a74c82",
  "@effect/ui-kit": "https://pkg.pr.new/Effect-TS/ui/@effect/ui-kit@9a74c82",
  ...
},
"overrides": {
  "@effect/ui": "https://pkg.pr.new/Effect-TS/ui/@effect/ui@9a74c82",
  "effect": "4.1.6"
}
```

then `cd app && rm -rf node_modules && npm install && npm run build && npm run test:e2e`.
(Check the exact URLs on pkg.pr.new for that commit; they follow
`https://pkg.pr.new/<owner>/<repo>/<package>@<short-sha>`.) Keep `effect` at the version the
snapshot was built with (4.1.6 here). When everything passes, the `vendor/` folder can be deleted.

## 14. Rolling out notes as paper notes (an existing project)

The notes change (the boards of paper notes on Mes and Súper) needs **two new migrations, in this order**, applied
**before** the new app is deployed:

1. `supabase/migrations/20261208000100_notes.sql`: the `notes` table, its rules and history, the reads, and the
   import of the old text boxes.
2. `supabase/migrations/20261208000200_notes_quieter.sql`: the board's order ("lista" notes last, folded past two:
   `note_board_list`, `month_notes` / `trip_notes` recreated on it) and `change_history.in_overview` (a colour-only
   note change is left out of the Historial's "Todo"). It writes no data.

The new app reads `month_notes`, `trip_notes`, `note_board_info`, `note_list` and `change_history.in_overview`;
without both migrations its notes board says "No se pudieron cargar las notas" (or the Historial fails). The old
app keeps working after them (nothing it uses is removed: the old `months.note` and `grocery_trips.note` columns
stay, `change_history` only gains a column at the end), so applying first is safe.

What the migration does on the live data: every non-empty "Notas del mes" (`months.note`) and "Notas de esta
compra" (`grocery_trips.note`) becomes a note on its board, with its author (whoever last wrote it, from the
history; for a trip, whoever started it) and its time. Closed months and finished trips get theirs too, read only.
Nothing is written to the Historial by this (see `docs/data-model.md` › Notes).

### Steps

1. **Back up** first: Dashboard › Database › Backups (or `supabase db dump -f before-notes.sql`).
2. **Check the earlier migrations are there**, including Súper: `supabase migration list` (after `supabase link`),
   or in the SQL editor `select version from supabase_migrations.schema_migrations order by version;`.
   The last two before this one are `20261204000100` (groceries) and `20261205000100` (grocery notes); apply them
   first if they are missing (section 3).
3. **Apply the two notes migrations, in order**:
   - CLI: `supabase db push` (it applies only the files it has not applied yet, in file order; it should list
     exactly `20261208000100_notes.sql` then `20261208000200_notes_quieter.sql`).
   - Or SQL editor: paste the whole of `20261208000100_notes.sql`, **Run**, wait for "Success"; then the whole of
     `20261208000200_notes_quieter.sql`, **Run**, "Success". Then record both like the earlier files, so the CLI
     does not try them again later:
     `insert into supabase_migrations.schema_migrations (version, name) values ('20261208000100', 'notes'), ('20261208000200', 'notes_quieter');`
4. **Deploy the new app** (push the branch to `main` / Cloudflare Pages deployment, section 9) and open it once on
   each phone (the installed app takes the new version on the next open, or the one after).
5. **Pick up anything written in the old text boxes in between** (between step 3 and both phones running the new
   app): in the SQL editor run `select public.import_legacy_notes();`. It returns how many notes it made (0 is
   normal). It is safe to run again; it never duplicates a note and never brings back one that was deleted.

Rollback: the migration only adds. Redeploying the previous app build brings back the old text boxes, which still
show the old texts, but notes written in the new app are not in them.

### Verification checklist (notes)

In the SQL editor:
- [ ] `select count(*) from public.notes where imported_from is not null;` is at least
      `select (select count(*) from public.months where note ~ '\S') + (select count(*) from public.grocery_trips where note ~ '\S');`
      (more only if an old text was longer than 500 characters: it is split into several notes).
- [ ] `select count(*) from public.changes where table_name = 'notes';` is 0 right after step 3 (no Historial noise).
- [ ] Both are recorded: `select version from supabase_migrations.schema_migrations where version like '20261208%' order by version;`
      gives `20261208000100`, `20261208000200`.
- [ ] `select count(*) from public.change_history where not in_overview;` runs (0 right after step 3) and
      `select board_position, folded from public.note_board_list limit 1;` runs.
- [ ] `select tgname, tgenabled from pg_trigger where tgrelid = 'public.notes'::regclass and not tgisinternal;`
      lists five triggers, all `O` (on).
- [ ] `select relrowsecurity from pg_class where oid = 'public.notes'::regclass;` is `true`; signed out,
      `curl https://<project-ref>.supabase.co/rest/v1/notes -H "apikey: <publishable key>"` is refused.
- [ ] Advisors › Security: nothing new beyond the two known notices (section "Live Supabase project" in
      `docs/evidence/README.md`).

On the phones:
- [ ] Mes shows "Notas del mes" as paper notes; an old note is there, with its author's name.
- [ ] A new note by David starts yellow and one by Pau starts blue (the first member to join gets yellow); the
      colour can be changed.
- [ ] With notes, "+ Nueva nota" is a small button next to "n pendientes"; with none, one short dashed line.
- [ ] Open a note: change its text and colour, "Marcar como lista" (the note goes flat with a "Lista · <name>"
      stamp and moves after the open ones), "Reabrir", "Eliminar nota" (asks first), then Historial › Eliminados ›
      "Restaurar". "Ver cambios (n)" opens the note's own history (no "Deshacer" on "Agregada").
- [ ] Three notes marked "lista": they fold behind "Ver listas (3)"; tapping it shows them.
- [ ] Historial shows "Nota agregada", "Nota cambiada", "Nota lista", "Nota eliminada"; "Deshacer" works on them.
      A change of colour only is not in "Todo" but is under "Notas".
- [ ] With the month open on both phones, a note added on one appears on the other without reloading, with a
      two-line notice "<name> agregó la nota" / "“…”" and "Ver".
- [ ] A closed month: its notes are readable, no "Nueva nota", no "Lista" buttons.
- [ ] Súper: "Notas de esta compra" is a board too; after "Terminar compra" the next trip starts with no notes.
- [ ] Offline (airplane mode, after opening the month online): the notes are readable with "Sin conexión: las
      notas se pueden leer, pero no cambiar."; nothing can be added until the connection is back.

## 15. The assistant (finance agent)

The "Asistente" tab talks to Claude with your own Anthropic API credits. The key stays in Supabase.

1. Apply the migration `supabase/migrations/20261216000100_assistant.sql` (step 3).
2. Create an API key at <https://console.anthropic.com> (Settings › API keys). A workspace with its own spend
   limit is a good idea.
3. Save it as a secret of the Supabase project: Dashboard › Edge Functions › Secrets › name `ANTHROPIC_API_KEY`.
   With the CLI: `supabase secrets set ANTHROPIC_API_KEY=...`. Never put it in a `VITE_` variable, in Cloudflare
   Pages or in the repository: anything the app can read, anyone can read.
4. Deploy the function: `supabase functions deploy assistant --no-verify-jwt` (the function checks the session
   itself, so that it can answer the browser's CORS preflight).
5. Deploy the app. In "Asistente" ask "¿Cómo vamos este mes?".

Costs: Claude Opus 5.5 is US$4 per million input tokens and US$20 per million output tokens; a question usually
costs a few cents. "Asistente › Ajustes" shows what was spent this month and holds the monthly limit (US$15 until
changed); at the limit the assistant stops answering until the next month. Until the secret is saved the screen
says the assistant is not connected.

## 16. Rolling out shopping lists (an existing project)

One new migration, `supabase/migrations/20261222000100_grocery_lists.sql`, applied **before** the new app is deployed. The
new app needs it: without it Súper says it could not load the lists (the month still works). No new secret, no change to
the Edge Function.

What it does to the live data: each shopping trip becomes a list with a name from its date ("Compra del 13 dic"); the one
that is open stays open. Products, ticks, notes, amounts and the expenses they were noted on are not touched, and nothing
is written to the Historial.

**Between the migration and the deploy** the app on the phones is the previous one and works as always: the same open
purchase, ticking, adding, finishing (and the next one starting by itself), "Compras anteriores" and notes. Until a phone
takes the new version it can still start a purchase by itself; it shows in the new app as one more open list, which can be
deleted in "Editar lista".

### Steps

1. **Back up**: Dashboard › Database › Backups (or `supabase db dump -f before-lists.sql`).
2. **Check** the last migration there is `20261216000100`:
   `select version from supabase_migrations.schema_migrations order by version desc limit 3;`
   Note `select count(*) from public.grocery_trips;` for the checklist.
3. **Apply** the migration.
   - CLI: `supabase db push` (it should list only `20261222000100_grocery_lists.sql`).
   - Or SQL editor: paste the whole file, **Run**, "Success"; then
     `insert into supabase_migrations.schema_migrations (version, name) values ('20261222000100', 'grocery_lists');`
4. **Check it** (SQL, below) and open Súper on a phone: the previous app must work.
5. **Deploy the app**: merge to the production branch and run `scripts/deploy.sh` (section 9, "Deploying from the command
   line"), which also purges the cache. Open the app twice on each phone.

Rollback: redeploy the previous build; the migration can stay (it only adds). The previous app then shows one list, the
one open the longest.

### Verification checklist

In the SQL editor:
- [ ] `select count(*) from public.grocery_lists;` gives the number noted in step 2, and
      `select state, name, item_count, total_estimated, paid_crc from public.grocery_lists order by state, list_position;`
      shows the open one and the finished ones with their dates and amounts.
- [ ] `select count(*) from public.changes where table_name like 'grocery%';` is 0.
- [ ] `select tgname, tgenabled from pg_trigger where tgrelid = 'public.grocery_trips'::regclass and not tgisinternal;`
      lists `t10_name`, `t20_guard`, `t30_no_hard_delete`, `t40_stamp`, all `O`.
- [ ] Purchases noted on an expense before are linked to it: `select count(*) from public.grocery_trips where expense_id is not
      null and expense_change_id is null;` is 0, and `select real_crc, lists_crc, hand_crc from public.expense_grocery_notes;`
      has one row per expense with `real_crc = lists_crc + hand_crc` (`hand_crc` is 0 unless its amount was changed by hand).
- [ ] `select * from public.grocery_pay_period_choices order by choice_position;` lists the two payments of each open month.
- [ ] Signed out, `curl https://<project-ref>.supabase.co/rest/v1/grocery_lists -H "apikey: <publishable key>"` is refused.
- [ ] Database › Publications › `supabase_realtime` still includes `grocery_trips`, `grocery_trip_items`, `grocery_items`.
- [ ] Advisors › Security: nothing new.

On the phones, with the new app:
- [ ] Súper opens on the lists; the purchase that was open is there with its ticks. Leaving and coming back creates nothing.
- [ ] "Nueva lista" › a payment › "Usar la lista de siempre": every usual product is there. The total stays on top while
      scrolling, changes with each tick, and says how many products have no price.
- [ ] "Nueva lista" › "Empezar vacía": write three products one after another; the keyboard stays open.
- [ ] The month shows the list under its payment, and "Quedarían" does not change.
- [ ] Both phones on the same list: a tick on one shows on the other within a few seconds.
- [ ] Airplane mode with the list open: ticks stay and say they are saved; back online they reach the other phone.
- [ ] "Terminar compra" with an amount suggests "Comida" of that payment; the month and the Historial show it. A second
      list on the same payment offers "Comida" again with "ya anotado" and "con esta compra", warns when it goes over the
      plan, and adds to it; the expense then shows both lists. "Deshacer" on that change brings the first amount back.
- [ ] Editar lista › Eliminar lista, then Eliminadas › Restaurar lista: it comes back as it was.
- [ ] The assistant: "¿qué listas del súper hay abiertas?" and "hágame una lista vacía para el cumpleaños".

## 17. Correcting which month it is (an existing project)

One migration, `supabase/migrations/20261225000100_month_period.sql`, applied **before** the new app is deployed: the new
"Editar mes" sends the month, and without the migration it could not save. The previous app keeps working with it (it calls
the same function without the new, optional parameter). It changes no data.

Apply it with `supabase db push`, or paste it in the SQL editor and then
`insert into supabase_migrations.schema_migrations (version, name) values ('20261225000100', 'month_period');`

- [ ] `select count(*) from pg_proc where proname = 'update_month_details';` is 1.
- [ ] "Nuevo mes" suggests the 1st and the 15th of the month.
- [ ] "Editar mes" shows "Mes"; saving without changing anything adds nothing to the Historial.
