// A fake supabase-js client for unit tests (never bundled into the app). It implements the
// small part of the SupabaseClient surface SupabaseBackend uses, records every call, and
// answers queries through a handler the test provides. `network.down = true` makes every
// request fail the way supabase-js reports a failed fetch.
import type { SupabaseClient } from "@supabase/supabase-js"

export interface FakeQuery {
  readonly kind: "select" | "update" | "insert" | "rpc"
  readonly table: string
  readonly columns?: string | undefined
  readonly values?: unknown
  readonly filters: ReadonlyArray<readonly [string, string, unknown]>
  readonly single: boolean
  readonly head: boolean
}

export interface FakeResult {
  readonly data?: unknown
  readonly error?: { readonly message: string; readonly code?: string } | null
  readonly count?: number | null
}

export interface FakeAuthError {
  readonly name: string
  readonly message: string
  readonly status?: number | undefined
  readonly code?: string | undefined
}

export interface FakeSession {
  readonly access_token: string
  readonly user: { readonly id: string; readonly email: string; readonly user_metadata?: Record<string, unknown> | undefined }
}

type AuthCallback = (event: string, session: FakeSession | null) => void
type ChangeCallback = (payload: { readonly new: unknown }) => void
type StatusCallback = (status: string) => void

export interface FakeChannel {
  readonly name: string
  readonly bindings: Array<{ readonly type: string; readonly filter: Record<string, unknown>; readonly callback: ChangeCallback }>
  statusCallback: StatusCallback | undefined
  removed: boolean
}

export interface FakeSupabaseOptions {
  readonly session?: FakeSession | null
  readonly handle: (query: FakeQuery) => FakeResult
  readonly otp?: (email: string) => FakeAuthError | null
  readonly verify?: (email: string, token: string) => { readonly session: FakeSession } | FakeAuthError
  /** signInWithPassword: a session, or GoTrue's error ("Invalid login credentials"). */
  readonly password?: (email: string, password: string) => { readonly session: FakeSession } | FakeAuthError
  /** updateUser: null = accepted. */
  readonly updateUser?: (attributes: { readonly password?: string; readonly data?: Record<string, unknown> }) => FakeAuthError | null
}

export const FETCH_FAILED = { message: "TypeError: Failed to fetch", code: "" }

export const makeFakeSupabase = (options: FakeSupabaseOptions) => {
  const network = { down: false }
  const queries: Array<FakeQuery> = []
  const channels: Array<FakeChannel> = []
  const authListeners = new Set<AuthCallback>()
  let session: FakeSession | null = options.session ?? null
  const signOutCalls: Array<unknown> = []
  const updateUserCalls: Array<{ password?: string; data?: Record<string, unknown> }> = []

  const respond = (query: FakeQuery): Promise<FakeResult> => {
    queries.push(query)
    if (network.down) return Promise.resolve({ data: null, error: FETCH_FAILED })
    const result = options.handle(query)
    return Promise.resolve({ data: result.data ?? null, error: result.error ?? null, count: result.count ?? null })
  }

  const builder = (
    table: string,
    kind: FakeQuery["kind"],
    base: { readonly columns?: string | undefined; readonly values?: unknown; readonly head?: boolean | undefined } = {}
  ) => {
    const state = {
      kind,
      table,
      columns: base.columns,
      values: base.values,
      filters: [] as Array<readonly [string, string, unknown]>,
      single: false,
      head: base.head ?? false
    }
    const self: Record<string, unknown> = {
      select: (columns?: string, opts?: { head?: boolean }) => {
        if (state.kind === "select") state.columns = columns
        if (opts?.head === true) state.head = true
        return self
      },
      eq: (c: string, v: unknown) => (state.filters.push([c, "eq", v]), self),
      in: (c: string, v: ReadonlyArray<unknown>) => (state.filters.push([c, "in", v]), self),
      is: (c: string, v: unknown) => (state.filters.push([c, "is", v]), self),
      not: (c: string, op: string, v: unknown) => (state.filters.push([c, `not.${op}`, v]), self),
      order: () => self,
      limit: () => self,
      single: () => ((state.single = true), self),
      maybeSingle: () => ((state.single = true), self),
      then: (resolve: (r: FakeResult) => unknown, reject: (e: unknown) => unknown) =>
        respond({ ...state, filters: [...state.filters] }).then(resolve, reject)
    }
    return self
  }

  const emitAuth = (event: string) => {
    for (const listener of authListeners) listener(event, session)
  }

  const client = {
    from: (table: string) => ({
      select: (columns?: string, opts?: { head?: boolean }) => builder(table, "select", { columns, head: opts?.head }),
      update: (values: unknown) => builder(table, "update", { values }),
      insert: (values: unknown) => builder(table, "insert", { values })
    }),
    rpc: (fn: string, args: unknown) => builder(fn, "rpc", { values: args }),
    auth: {
      getSession: async () =>
        network.down && session === null ? { data: { session: null }, error: null } : { data: { session }, error: null },
      onAuthStateChange: (callback: AuthCallback) => {
        authListeners.add(callback)
        // supabase-js emits INITIAL_SESSION to every new listener, asynchronously.
        queueMicrotask(() => callback("INITIAL_SESSION", session))
        return { data: { subscription: { unsubscribe: () => authListeners.delete(callback) } } }
      },
      signInWithOtp: async ({ email }: { email: string }) => {
        if (network.down) return { data: {}, error: { name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 } }
        return { data: {}, error: options.otp?.(email) ?? null }
      },
      verifyOtp: async ({ email, token }: { email: string; token: string }) => {
        const result = options.verify?.(email, token) ?? { name: "AuthApiError", message: "no verify handler" }
        if ("session" in result) {
          session = result.session
          emitAuth("SIGNED_IN")
          return { data: { session: result.session, user: result.session.user }, error: null }
        }
        return { data: { session: null, user: null }, error: result }
      },
      signInWithPassword: async ({ email, password }: { email: string; password: string }) => {
        if (network.down) return { data: { session: null, user: null }, error: { name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 } }
        const result = options.password?.(email, password) ??
          { name: "AuthApiError", message: "Invalid login credentials", status: 400, code: "invalid_credentials" }
        if ("session" in result) {
          session = result.session
          emitAuth("SIGNED_IN")
          return { data: { session: result.session, user: result.session.user }, error: null }
        }
        return { data: { session: null, user: null }, error: result }
      },
      updateUser: async (attributes: { password?: string; data?: Record<string, unknown> }) => {
        updateUserCalls.push(attributes)
        const error = options.updateUser?.(attributes) ?? null
        if (error !== null || session === null) return { data: { user: null }, error: error ?? { name: "AuthSessionMissingError", message: "no session" } }
        session = { ...session, user: { ...session.user, user_metadata: { ...session.user.user_metadata, ...attributes.data } } }
        emitAuth("USER_UPDATED")
        return { data: { user: session.user }, error: null }
      },
      signOut: async (opts?: unknown) => {
        signOutCalls.push(opts)
        session = null
        emitAuth("SIGNED_OUT")
        return { error: null }
      }
    },
    channel: (name: string) => {
      const channel: FakeChannel = { name, bindings: [], statusCallback: undefined, removed: false }
      channels.push(channel)
      const api = {
        on: (type: string, filter: Record<string, unknown>, callback: ChangeCallback) => {
          channel.bindings.push({ type, filter, callback })
          return api
        },
        subscribe: (statusCallback?: StatusCallback) => {
          channel.statusCallback = statusCallback
          queueMicrotask(() => statusCallback?.("SUBSCRIBED"))
          return api
        },
        __fake: channel
      }
      return api
    },
    removeChannel: async (api: { __fake: FakeChannel }) => {
      api.__fake.removed = true
      return "ok"
    }
  }

  return {
    client: client as unknown as SupabaseClient,
    network,
    queries,
    channels,
    signOutCalls,
    updateUserCalls,
    /** The live (not removed) channels. */
    open: () => channels.filter((c) => !c.removed),
    /** A row inserted into public.changes, as Realtime delivers it to every open channel. */
    insertChange: (row: Record<string, unknown>) => {
      for (const c of channels) {
        if (!c.removed) for (const b of c.bindings) if ((b.filter as { table?: string }).table === "changes") b.callback({ new: row })
      }
    },
    /** Any change to a grocery table, as Realtime delivers it to the bindings on that table. */
    changeTable: (table: string, row: Record<string, unknown> = {}) => {
      for (const c of channels) {
        if (!c.removed) for (const b of c.bindings) if ((b.filter as { table?: string }).table === table) b.callback({ new: row })
      }
    },
    /** Realtime status for every open channel (e.g. "CHANNEL_ERROR", then "SUBSCRIBED" after a rejoin). */
    status: (status: string) => {
      for (const c of channels) if (!c.removed) c.statusCallback?.(status)
    },
    setSession: (next: FakeSession | null, event: string) => {
      session = next
      emitAuth(event)
    }
  }
}

/** Lets queued microtasks and promise callbacks run. */
export const settle = () => new Promise((r) => setTimeout(r, 20))
