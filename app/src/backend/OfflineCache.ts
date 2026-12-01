// Offline reading of the last loaded month (Supabase mode).
//
// Where: at the Backend layer, inside SupabaseBackend (see app/README.md › "Offline reading"
// for why not the service worker). Every successful read of what the month screens show
// (months list, Mes view, extras, comparison, history) is saved per user in IndexedDB with
// the time it was read. When a read then fails for lack of network, the saved copy is
// served instead and the connection state turns offline with that time, which the app shows
// as "Sin conexión · datos de <hora>". While offline every write is refused up front with
// BackendError "offline": nothing is queued, nothing is sent later.
// The copy is per user and is deleted on sign-out.
import { BackendError, type User } from "#domain/Budget"
import { Effect, Option, SubscriptionRef } from "effect"
import type { ConnectionState } from "./Backend.ts"

export interface Snapshot {
  readonly value: unknown
  readonly savedAt: string
}

/** Where snapshots are kept: IndexedDB in the browser, memory in tests. */
export interface SnapshotStore {
  readonly get: (key: string) => Promise<Snapshot | undefined>
  readonly set: (key: string, snapshot: Snapshot) => Promise<void>
  readonly clear: () => Promise<void>
}

export const memorySnapshotStore = (): SnapshotStore => {
  const map = new Map<string, Snapshot>()
  return {
    get: async (key) => map.get(key),
    set: async (key, snapshot) => void map.set(key, snapshot),
    clear: async () => map.clear()
  }
}

/**
 * IndexedDB store "presupuesto-offline" with one object store of snapshots by key.
 * Any IndexedDB failure (private mode, quota) just means no offline copy: reads and writes
 * still work online.
 */
export const indexedDbSnapshotStore = (name = "presupuesto-offline"): SnapshotStore => {
  const STORE = "snapshots"
  let opened: Promise<IDBDatabase> | undefined
  const open = () =>
    (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1)
      request.onupgradeneeded = () => request.result.createObjectStore(STORE)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    }))
  const tx = async <A>(mode: IDBTransactionMode, f: (store: IDBObjectStore) => IDBRequest<A>): Promise<A> => {
    const db = await open()
    return new Promise<A>((resolve, reject) => {
      const request = f(db.transaction(STORE, mode).objectStore(STORE))
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  }
  return {
    get: (key) => tx("readonly", (s) => s.get(key) as IDBRequest<Snapshot | undefined>).catch(() => undefined),
    set: (key, snapshot) => tx("readwrite", (s) => s.put(snapshot, key)).then(() => undefined, () => undefined),
    clear: () => tx("readwrite", (s) => s.clear()).then(() => undefined, () => undefined)
  }
}

export interface OfflineCacheOptions {
  readonly store: SnapshotStore
  readonly now?: (() => Date) | undefined
  /** navigator.onLine where there is one; the browser saying "offline" refuses writes at once. */
  readonly browserOnline?: (() => boolean) | undefined
}

const USER_KEY = "session-user"

export const makeOfflineCache = (options: OfflineCacheOptions) =>
  Effect.gen(function*() {
    const now = options.now ?? (() => new Date())
    const browserOnline = options.browserOnline ?? (() => globalThis.navigator?.onLine !== false)
    const state = yield* SubscriptionRef.make<ConnectionState>({ online: true, cachedAt: null })
    let userId: string | null = null

    const promise = <A>(f: () => Promise<A>) => Effect.promise(f)

    const markOnline = SubscriptionRef.update(state, (s) => (s.online ? s : { online: true, cachedAt: null }))
    const markOffline = (cachedAt: string) =>
      SubscriptionRef.update(state, (s) =>
        // Keep the OLDEST time shown: the screen is at least that old.
        !s.online && s.cachedAt !== null && s.cachedAt < cachedAt ? s : { online: false, cachedAt })

    const isNetwork = (e: BackendError) => e.reason === "network" || e.reason === "offline"

    const fromSnapshot = <A>(name: string, error: BackendError): Effect.Effect<A, BackendError> =>
      Effect.suspend(() => userId === null
        ? Effect.fail(error)
        : Effect.flatMap(promise(() => options.store.get(`${userId}:${name}`)), (snapshot) =>
          snapshot === undefined
            ? Effect.fail(new BackendError({ reason: "offline", message: `no saved copy of ${name}: ${error.message}` }))
            : Effect.as(markOffline(snapshot.savedAt), snapshot.value as A)))

    /**
     * A read that is saved when it works and served from the saved copy when the network is
     * down. When the browser already says it is offline, the saved copy is served at once
     * (supabase-js would otherwise retry a GET for several seconds first).
     */
    // Suspended: the Backend builds these Effects once and runs them many times.
    const cached = <A>(name: string, read: Effect.Effect<A, BackendError>): Effect.Effect<A, BackendError> =>
      Effect.suspend(() => !browserOnline()
        ? fromSnapshot<A>(name, new BackendError({ reason: "offline", message: "the browser is offline" }))
        : Effect.matchEffect(read, {
        onSuccess: (value) =>
          Effect.andThen(markOnline, () => {
            const key = userId === null ? undefined : `${userId}:${name}`
            return key === undefined
              ? Effect.succeed(value)
              : Effect.as(promise(() => options.store.set(key, { value, savedAt: now().toISOString() })), value)
          }),
        onFailure: (error) => (isNetwork(error) ? fromSnapshot<A>(name, error) : Effect.fail(error))
      }))

    /** The signed-in user was read online: remember it (and whose snapshots to use). */
    const rememberUser = (user: User) =>
      Effect.andThen(
        Effect.sync(() => {
          userId = user.id
        }),
        promise(() => options.store.set(USER_KEY, { value: user, savedAt: now().toISOString() }))
      )

    /** The profile could not be read for lack of network: the remembered user of this session, if any. */
    const rememberedUser = (sessionUserId: string): Effect.Effect<Option.Option<User>> =>
      Effect.flatMap(promise(() => options.store.get(USER_KEY)), (snapshot) => {
        const user = snapshot?.value as User | undefined
        if (user === undefined || user.id !== sessionUserId) return Effect.succeed(Option.none())
        return Effect.as(
          Effect.andThen(Effect.sync(() => {
            userId = user.id
          }), markOffline(snapshot!.savedAt)),
          Option.some(user)
        )
      })

    /** A small value kept on the device for the signed-in person (e.g. ticks waiting to be sent). */
    const keep = (name: string, value: unknown): Effect.Effect<void> =>
      Effect.suspend(() => userId === null
        ? Effect.void
        : promise(() => options.store.set(`${userId}:${name}`, { value, savedAt: now().toISOString() })))
    const kept = <A>(name: string): Effect.Effect<A | undefined> =>
      Effect.suspend(() => userId === null
        ? Effect.succeed(undefined)
        : Effect.map(promise(() => options.store.get(`${userId}:${name}`)), (snapshot) => snapshot?.value as A | undefined))
    /** True when the last read failed for lack of network, or the browser says it is offline. */
    const offlineNow: Effect.Effect<boolean> = Effect.map(SubscriptionRef.get(state), (s) => !s.online || !browserOnline())

    /** Before any write: refused while offline (never queued). */
    const guardWrite: Effect.Effect<void, BackendError> = Effect.flatMap(SubscriptionRef.get(state), (s) =>
      s.online && browserOnline()
        ? Effect.void
        : Effect.fail(new BackendError({ reason: "offline", message: "offline: writes are disabled" })))

    /** Sign-out: forget the user and every saved copy (a shared phone keeps nothing). */
    const forget = Effect.andThen(
      Effect.sync(() => {
        userId = null
      }),
      Effect.andThen(promise(() => options.store.clear()), markOnline)
    )

    /** The browser says the network is back: try again (the next good read turns it online). */
    const retry = markOnline

    return {
      cached,
      browserOffline: () => !browserOnline(),
      rememberUser,
      rememberedUser,
      guardWrite,
      keep,
      kept,
      offlineNow,
      forget,
      retry,
      isNetwork,
      connection: SubscriptionRef.changes(state)
    }
  })

export type OfflineCache = Effect.Success<ReturnType<typeof makeOfflineCache>>
