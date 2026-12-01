// Picks the Backend implementation at startup.
//   - SupabaseBackend when VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY are set,
//   - LocalBackend otherwise, or whenever the URL has ?local=1.
// Each implementation is a dynamic import, so the Supabase build does not download PGlite
// and the SQL, and the local build does not download supabase-js.
// ?reset=1 (local mode) starts from an empty local database.
import type { BackendError } from "#domain/Budget"
import { Effect, Layer } from "effect"
import type { Reactivity } from "effect/reactivity"
import type { Backend, BackendMode } from "./Backend.ts"
import { sealInspector } from "./inspector.ts"

export interface BackendChoice {
  readonly mode: BackendMode
  readonly reset: boolean
}

export const chooseBackend = (env: ImportMetaEnv, search: string): BackendChoice => {
  const params = new URLSearchParams(search)
  const url = env.VITE_SUPABASE_URL ?? ""
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY ?? ""
  const forceLocal = params.has("local")
  return {
    mode: url !== "" && key !== "" && !forceLocal ? "supabase" : "local",
    reset: params.has("reset")
  }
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
  env: ImportMetaEnv
): Layer.Layer<Backend, BackendError, Reactivity.Reactivity> =>
  choice.mode === "supabase"
    ? Layer.unwrap(
      // No LocalBackend inspector (raw SQL) may ever exist next to the real backend.
      Effect.sync(sealInspector).pipe(
        Effect.andThen(Effect.promise(() => import("./SupabaseBackend.ts"))),
        Effect.map((m) =>
          m.layer({ url: env.VITE_SUPABASE_URL ?? "", publishableKey: env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "" })
        )
      )
    )
    : Layer.unwrap(
      Effect.gen(function*() {
        if (choice.reset) yield* deleteLocalDatabase
        const [local, sql] = yield* Effect.promise(() => Promise.all([import("./LocalBackend.ts"), import("./sql.ts")]))
        return local.layer({ sql: sql.sqlSources, dataDir: LOCAL_DB, keyStore: local.localStorageKeyStore, exposeInspector: true })
      })
    )
