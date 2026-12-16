// Picks the Backend implementation at startup.
//   - SupabaseBackend when VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY are set,
//   - LocalBackend otherwise, or whenever the URL has ?local=1.
// Each implementation is a dynamic import, so the Supabase build does not download PGlite
// and the SQL, and the local build does not download supabase-js.
// ?reset=1 (local mode) starts from an empty local database.
import type { BackendError } from "#domain/Budget"
import { Effect, Layer } from "effect"
import type { Reactivity } from "effect/reactivity"
import { Backend, type BackendMode, type BackendShape } from "./Backend.ts"
import { sealInspector } from "./inspector.ts"

export interface BackendChoice {
  readonly mode: BackendMode
  readonly reset: boolean
  /** Local mode, tests only (?delay=<ms>): every read waits this long, so loading states show. */
  readonly readDelayMs: number
  /**
   * Local mode, tests only (?antes=<migration file prefix>): apply only the migrations whose file
   * name sorts before it, so a test can build a database as it was before a migration, then
   * reload without it (the migration is applied on open, as on the live project).
   */
  readonly migrationsBefore: string | null
}

export const chooseBackend = (env: ImportMetaEnv, search: string): BackendChoice => {
  const params = new URLSearchParams(search)
  const url = env.VITE_SUPABASE_URL ?? ""
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY ?? ""
  const forceLocal = params.has("local")
  const mode = url !== "" && key !== "" && !forceLocal ? "supabase" : "local"
  const delay = Number(params.get("delay") ?? "0")
  return {
    mode,
    reset: params.has("reset"),
    readDelayMs: mode === "local" && Number.isFinite(delay) && delay > 0 ? Math.min(delay, 10_000) : 0,
    migrationsBefore: mode === "local" && /^\d{8,14}/.test(params.get("antes") ?? "") ? params.get("antes") : null
  }
}

/** Every read (get* / list* / preview* methods and currentUser) waits `ms` first. */
export const delayReads = (backend: BackendShape, ms: number): BackendShape => {
  if (ms <= 0) return backend
  const out: Record<string, unknown> = { ...backend }
  for (const [name, member] of Object.entries(backend)) {
    if (!/^(get|list|preview)/.test(name)) continue
    out[name] = typeof member === "function"
      ? (...args: ReadonlyArray<unknown>) => Effect.delay((member as (...a: ReadonlyArray<unknown>) => Effect.Effect<unknown>)(...args), ms)
      : Effect.isEffect(member)
      ? Effect.delay(member, ms)
      : member
  }
  return out as unknown as BackendShape
}

/**
 * The demo has no assistant function. The e2e tests set `window.__assistantEndpoint` before the
 * app loads to point the demo's assistant at a scripted server; nothing else ever sets it.
 */
const testAssistantEndpoint = () => {
  const url = (globalThis as { readonly __assistantEndpoint?: unknown }).__assistantEndpoint
  return typeof url === "string" && url !== "" ? { baseURL: url, headers: {} } : undefined
}

const LOCAL_DB = "idb://presupuesto-local"

const deleteLocalDatabase = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      // PGlite's idb:// store is the IndexedDB database "/pglite/<name>".
      const request = indexedDB.deleteDatabase(`/pglite/${LOCAL_DB.slice("idb://".length)}`)
      request.onsuccess = request.onerror = request.onblocked = () => resolve()
    })
)

export const backendLayer = (
  choice: BackendChoice,
  env: ImportMetaEnv,
  /** Session tokens from an invite link's address (pwa/authRedirect.ts), Supabase mode only. */
  linkSession: { readonly accessToken: string; readonly refreshToken: string } | null = null
): Layer.Layer<Backend, BackendError, Reactivity.Reactivity> =>
  choice.mode === "supabase"
    ? Layer.unwrap(
      // No LocalBackend inspector (raw SQL) may ever exist next to the real backend.
      Effect.sync(sealInspector).pipe(
        Effect.andThen(Effect.promise(() => import("./SupabaseBackend.ts"))),
        Effect.map((m) =>
          m.layer({ url: env.VITE_SUPABASE_URL ?? "", publishableKey: env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "", linkSession })
        )
      )
    )
    : Layer.unwrap(
      Effect.gen(function*() {
        if (choice.reset) yield* deleteLocalDatabase
        const [local, sql] = yield* Effect.promise(() => Promise.all([import("./LocalBackend.ts"), import("./sql.ts")]))
        const before = choice.migrationsBefore
        const sources = before === null
          ? sql.sqlSources
          : { ...sql.sqlSources, migrations: sql.sqlSources.migrations.filter((m) => m.name < before) }
        const layer = local.layer({ sql: sources, dataDir: LOCAL_DB, keyStore: local.localStorageKeyStore, exposeInspector: true, assistantEndpoint: testAssistantEndpoint() })
        return choice.readDelayMs > 0
          ? Layer.effect(Backend, Backend.useSync((b) => delayReads(b, choice.readDelayMs))).pipe(Layer.provide(layer))
          : layer
      })
    )
