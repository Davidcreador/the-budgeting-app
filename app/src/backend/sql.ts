// The database SQL, loaded at build time from ../supabase (single source of truth:
// nothing is copied into app/). Vite inlines the files as strings; the same glob works
// under Vitest. Only LocalBackend imports this module, so the Supabase build never
// ships the SQL.
import stubs from "../../../supabase/tests/supabase-stubs.sql?raw"
import seed from "../../../supabase/seed.sql?raw"

const files = import.meta.glob<string>("../../../supabase/migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true
})

export interface Migration {
  readonly name: string
  readonly sql: string
}

export interface SqlSources {
  /** Supabase stand-ins (roles, auth.users, auth.uid()). */
  readonly stubs: string
  /** In file-name order, as the Supabase CLI applies them. */
  readonly migrations: ReadonlyArray<Migration>
  readonly seed: string
}

export const sqlSources: SqlSources = {
  stubs,
  migrations: Object.entries(files)
    .map(([path, sql]) => ({ name: path.split("/").pop() ?? path, sql }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  seed
}
