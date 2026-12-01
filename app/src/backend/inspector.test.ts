// The LocalBackend inspector (window.__presupuestoLocal, raw SQL) can never exist while the
// Supabase backend is active.
import { Effect, Exit } from "effect"
import { Reactivity } from "effect/reactivity"
import { describe, expect, it } from "vitest"
import { Backend } from "./Backend.ts"
import { exposeInspector, INSPECTOR_KEY, isInspectorSealed, sealInspector } from "./inspector.ts"
import { makeLocalBackend, memoryKeyStore, openLocalDatabase } from "./LocalBackend.ts"
import { backendLayer, chooseBackend } from "./select.ts"
import { sqlSources } from "./sql.ts"

const env = (url: string, key: string) =>
  ({ VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: key } as unknown as ImportMetaEnv)

describe("local inspector", () => {
  it("is exposed in local mode and refused once sealed", () => {
    const target: Record<string, unknown> = {}
    exposeInspector({ sql: 1 }, "local", target)
    expect(target[INSPECTOR_KEY]).toEqual({ sql: 1 })
    sealInspector(target)
    expect(target[INSPECTOR_KEY]).toBeUndefined()
    expect(isInspectorSealed(target)).toBe(true)
    expect(() => exposeInspector({ sql: 2 }, "local", target)).toThrow(/not available/)
    // Even a direct assignment cannot bring it back (strict mode: read-only property).
    expect(() => {
      target[INSPECTOR_KEY] = { sql: 3 }
    }).toThrow(TypeError)
    expect(() => delete target[INSPECTOR_KEY]).toThrow(TypeError)
    expect(target[INSPECTOR_KEY]).toBeUndefined()
    expect(() => exposeInspector({}, "supabase", {})).toThrow(/not available/)
  })

  it("never exists when the Supabase backend is active, and LocalBackend cannot add it afterwards", async () => {
    const choice = chooseBackend(env("https://example.supabase.co", "sb_publishable_x"), "")
    expect(choice.mode).toBe("supabase")
    // Something left over from before (e.g. an earlier local session in the same page).
    ;(globalThis as Record<string, unknown>)[INSPECTOR_KEY] = { sql: "left over" }

    const program = Effect.gen(function*() {
      const backend = yield* Backend
      return backend.mode
    }).pipe(
      Effect.provide(backendLayer(choice, env("https://example.supabase.co", "sb_publishable_x"))),
      Effect.provide(Reactivity.layer)
    )
    expect(await Effect.runPromise(program)).toBe("supabase")
    expect((globalThis as Record<string, unknown>)[INSPECTOR_KEY]).toBeUndefined()
    expect(Object.keys(globalThis)).not.toContain(INSPECTOR_KEY)
    expect(isInspectorSealed()).toBe(true)

    // A LocalBackend asked to expose the inspector in the same page fails instead.
    const db = await openLocalDatabase({ sql: sqlSources })
    try {
      const exit = await Effect.runPromiseExit(
        makeLocalBackend(db, { sql: sqlSources, keyStore: memoryKeyStore(), exposeInspector: true }).pipe(
          Effect.provide(Reactivity.layer)
        )
      )
      expect(Exit.isFailure(exit)).toBe(true)
      expect((globalThis as Record<string, unknown>)[INSPECTOR_KEY]).toBeUndefined()
    } finally {
      await db.close()
    }
  }, 60_000)

  it("?local=1 picks LocalBackend even with Supabase configured (then there is no Supabase backend)", () => {
    expect(chooseBackend(env("https://example.supabase.co", "k"), "?local=1").mode).toBe("local")
    expect(chooseBackend(env("", ""), "").mode).toBe("local")
  })
})

