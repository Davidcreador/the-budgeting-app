// `window.__presupuestoLocal`: LocalBackend's e2e inspection hook (raw SQL on the in-browser
// demo database). It must never exist when the Supabase backend is active:
//   - select.ts calls `sealInspector()` before it builds SupabaseBackend: the global is
//     deleted and redefined as a non-writable, non-configurable `undefined`, so nothing
//     loaded later (LocalBackend included) can put it back;
//   - `exposeInspector()` (used by LocalBackend) refuses on a sealed global and in Supabase mode.
// Tests: src/backend/inspector.test.ts.

export const INSPECTOR_KEY = "__presupuestoLocal"

const SEALED = Symbol.for("presupuesto.inspectorSealed")

type Target = Record<string | symbol, unknown>

/** Removes the inspector and makes sure it cannot be set again on this global. */
export const sealInspector = (target: object = globalThis): void => {
  const t = target as Target
  if (t[SEALED] === true) return
  delete t[INSPECTOR_KEY]
  Object.defineProperty(t, INSPECTOR_KEY, { value: undefined, writable: false, configurable: false, enumerable: false })
  Object.defineProperty(t, SEALED, { value: true, writable: false, configurable: false, enumerable: false })
}

export const isInspectorSealed = (target: object = globalThis): boolean => (target as Target)[SEALED] === true

/** Puts the inspector on the global (local mode only). Throws if the global was sealed. */
export const exposeInspector = (inspector: unknown, mode: "local" | "supabase", target: object = globalThis): void => {
  if (mode !== "local" || isInspectorSealed(target)) {
    throw new Error("the local inspector is not available outside local mode")
  }
  ;(target as Target)[INSPECTOR_KEY] = inspector
}
