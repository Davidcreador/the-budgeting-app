// A FAKE Supabase project for the "supabase" Playwright project. The production build in
// dist-e2e-supabase is configured with VITE_SUPABASE_URL=https://fake-project.supabase.test;
// every request to that host is answered here with page.route: a tiny GoTrue (otp, verify,
// logout) and a tiny PostgREST (select with eq / is filters, single objects, counts, rpc).
//
// The data is REAL: the migrations, seed and create_month_from_base run on PGlite in Node and
// the rows are read from the same views the app reads (to_jsonb), so the numbers on screen are
// the database's own. What is NOT real: GoTrue's emails and tokens, PostgREST itself, RLS
// through PostgREST, and Realtime (its websocket is refused). See docs/SETUP.md for the live
// checks.
import type { Page, Route } from "@playwright/test"
import { PGlite } from "@electric-sql/pglite"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const FAKE_HOST = "fake-project.supabase.test"
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")

export const DAVID = { id: "00000000-0000-4000-8000-00000000da71", email: "david@example.test", name: "David" }

type Row = Record<string, unknown>

/** The rows the app reads, from the real views, for Diciembre 2026 (3975 × 436) created by David. */
export const loadFakeData = async (): Promise<Record<string, ReadonlyArray<Row>>> => {
  const db = new PGlite()
  try {
    await db.exec(await readFile(path.join(repo, "supabase/tests/supabase-stubs.sql"), "utf8"))
    const dir = path.join(repo, "supabase/migrations")
    for (const f of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
      await db.exec(await readFile(path.join(dir, f), "utf8"))
    }
    await db.exec(await readFile(path.join(repo, "supabase/seed.sql"), "utf8"))
    await db.query("insert into public.allowed_emails (email, name) values ($1, $2)", [DAVID.email, DAVID.name])
    await db.query("insert into auth.users (id, email) values ($1, $2)", [DAVID.id, DAVID.email])
    return await db.transaction(async (tx) => {
      await tx.exec("set local role authenticated")
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [DAVID.id])
      const monthId = (await tx.query<{ id: string }>(
        `select public.create_month_from_base('Diciembre 2026', '2026-12-01', 3975, 436, '2026-11-30', '2026-11-30', '2026-12-15') as id`
      )).rows[0]!.id
      // One note on the month's board (phase 8).
      await tx.query("insert into public.notes (month_id, body) values ($1, 'Aguinaldo llega el 20')", [monthId])
      // PGlite in Node stamps the real time: pin every timestamp to the suite's fixed instant
      // (30 Nov 2026, 3:41 p. m. Costa Rica), so the screen and the screenshots never vary.
      const FIXED = "2026-11-30T21:41:00+00:00"
      const pin = (r: Row): Row =>
        Object.fromEntries(Object.entries(r).map(([k, v]) => [k, /_at$/.test(k) && typeof v === "string" ? FIXED : v]))
      const rows = async (sql: string) => (await tx.query<{ j: Row }>(sql)).rows.map((r) => pin(r.j))
      return {
        profiles: await rows("select to_jsonb(p) as j from public.profiles p"),
        month_summary: await rows("select to_jsonb(s) as j from public.month_summary s"),
        pay_period_summary: await rows("select to_jsonb(p) as j from public.pay_period_summary p order by sort_order"),
        month_expenses: await rows("select to_jsonb(e) as j from public.month_expenses e order by slot desc, sort_order, created_at"),
        expenses: await rows("select to_jsonb(e) as j from public.expenses e"),
        extra_balance: await rows("select to_jsonb(b) as j from public.extra_balance b"),
        extra_income: [],
        change_history: await rows("select to_jsonb(h) as j from public.change_history h order by changed_at desc, id desc"),
        base_expenses: await rows("select to_jsonb(b) as j from public.base_expenses b order by period_slot desc, sort_order"),
        // The notes boards' reads (rpc month_notes / note_board_info), from the real functions.
        note_list: await rows("select to_jsonb(n) as j from public.note_list n order by sort_order desc"),
        month_notes: await rows(
          "select to_jsonb(n) as j from public.months m, public.month_notes(m.id) n order by m.period_start, n.board_position"
        ),
        note_board_info: await rows(
          "select to_jsonb(i) || jsonb_build_object('month_id', m.id) as j from public.months m, public.note_board_info(m.id) i"
        )
      }
    })
  } finally {
    await db.close()
  }
}

const b64url = (s: string) => Buffer.from(s).toString("base64url")
/** An unsigned JWT-shaped token (supabase-js only decodes it; nothing here checks signatures). */
export const fakeJwt = (sub: string) =>
  `${b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${
    b64url(JSON.stringify({ sub, role: "authenticated", aud: "authenticated", exp: 4102444800 }))
  }.c2lnbmF0dXJl`

export interface FakeSupabase {
  /** When true every request to the fake project fails like a dropped connection. */
  networkDown: boolean
  /** Requests that tried to WRITE (PATCH/POST to tables, write RPCs), in order. */
  readonly writes: Array<string>
  /** Every request path, in order. */
  readonly requests: Array<string>
  /** The account's password (email + password sign-in). */
  password: string
  /** Whether the account has chosen a password (user_metadata.has_password). */
  hasPassword: boolean
}

export const FAKE_PASSWORD = "una clave larga"

const WRITE_RPCS = new Set([
  "create_month_from_base", "update_month_details", "add_expense", "update_base_expense", "make_expense_repeat", "undo_change"
])

export const installFakeSupabase = async (page: Page, data: Record<string, ReadonlyArray<Row>>): Promise<FakeSupabase> => {
  const state: FakeSupabase = { networkDown: false, writes: [], requests: [], password: FAKE_PASSWORD, hasPassword: true }
  const user = () => ({
    id: DAVID.id, aud: "authenticated", role: "authenticated", email: DAVID.email,
    app_metadata: { provider: "email" }, user_metadata: state.hasPassword ? { has_password: true } : {},
    created_at: "2026-11-01T00:00:00Z"
  })
  const session = () => ({
    access_token: fakeJwt(DAVID.id), token_type: "bearer", expires_in: 3600 * 24 * 365 * 50,
    expires_at: 4102444800, refresh_token: "fake-refresh", user: user()
  })
  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({
      status,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*", "access-control-expose-headers": "content-range", ...headers },
      body: JSON.stringify(body)
    })

  await page.route(`https://${FAKE_HOST}/**`, async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    state.requests.push(`${request.method()} ${url.pathname}`)
    if (request.method() === "OPTIONS") {
      return route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-headers": "*",
          "access-control-allow-methods": "GET,POST,PUT,PATCH,HEAD,DELETE,OPTIONS"
        }
      })
    }
    if (state.networkDown) return route.abort("internetdisconnected")
    const p = url.pathname

    // ---- GoTrue ----
    if (p === "/auth/v1/otp") {
      const { email } = request.postDataJSON() as { email: string }
      if (email.startsWith("rapido")) {
        return json(route, 429, { code: 429, error_code: "over_email_send_rate_limit", msg: "email rate limit exceeded" })
      }
      if (email !== DAVID.email) {
        return json(route, 422, { code: 422, error_code: "otp_disabled", msg: "Signups not allowed for otp" })
      }
      return json(route, 200, {})
    }
    if (p === "/auth/v1/verify") {
      const { token } = request.postDataJSON() as { token: string }
      return token === "123456"
        ? json(route, 200, session())
        : json(route, 403, { code: 403, error_code: "otp_expired", msg: "Token has expired or is invalid" })
    }
    if (p === "/auth/v1/logout") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } })
    if (p === "/auth/v1/user") {
      if (request.method() === "PUT") {
        const body = request.postDataJSON() as { password?: string; data?: { has_password?: boolean } }
        if (body.password !== undefined && body.password.length < 6) {
          return json(route, 422, { code: 422, error_code: "weak_password", msg: "Password should be at least 6 characters" })
        }
        if (body.password !== undefined) state.password = body.password
        if (body.data?.has_password === true) state.hasPassword = true
      }
      return json(route, 200, user())
    }
    if (p === "/auth/v1/token") {
      if (url.searchParams.get("grant_type") === "password") {
        const { email, password } = request.postDataJSON() as { email: string; password: string }
        return email === DAVID.email && password === state.password
          ? json(route, 200, session())
          : json(route, 400, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" })
      }
      return json(route, 200, session())
    }

    // ---- PostgREST ----
    if (p.startsWith("/rest/v1/rpc/")) {
      const fn = p.slice("/rest/v1/rpc/".length)
      if (WRITE_RPCS.has(fn)) {
        state.writes.push(`rpc ${fn}`)
        return json(route, 200, null)
      }
      const args = (request.postDataJSON() ?? {}) as Record<string, unknown>
      if (fn === "month_history") return json(route, 200, (data.change_history ?? []).filter((r) => r.month_id === args.p_month_id))
      if (fn === "month_notes") {
        return json(route, 200, (data.month_notes ?? []).filter((r) => r.month_id === args.p_month_id))
      }
      if (fn === "note_board_info") return json(route, 200, (data.note_board_info ?? []).filter((r) => r.month_id === args.p_month_id))
      return json(route, 200, [])
    }
    if (p.startsWith("/rest/v1/")) {
      const table = p.slice("/rest/v1/".length)
      if (request.method() === "PATCH" || request.method() === "POST" || request.method() === "DELETE") {
        state.writes.push(`${request.method()} ${table}`)
        return json(route, 200, [{ id: "x" }])
      }
      let rows = [...(data[table] ?? [])]
      for (const [key, value] of url.searchParams) {
        if (["select", "order", "limit", "offset"].includes(key)) continue
        if (value.startsWith("eq.")) rows = rows.filter((r) => String(r[key]) === value.slice(3))
        else if (value === "is.null") rows = rows.filter((r) => r[key] === null || r[key] === undefined)
        else if (value === "not.is.null") rows = rows.filter((r) => r[key] !== null && r[key] !== undefined)
      }
      const limit = url.searchParams.get("limit")
      const total = rows.length
      if (limit !== null) rows = rows.slice(0, Number(limit))
      // select=a,b,alias:col
      const select = url.searchParams.get("select") ?? "*"
      if (select !== "*") {
        const cols = select.split(",").map((c) => c.trim()).filter((c) => c !== "")
        rows = rows.map((r) => Object.fromEntries(cols.map((c) => {
          const [alias, col] = c.includes(":") ? c.split(":") as [string, string] : [c, c]
          return [alias, r[col]]
        })))
      }
      const headers: Record<string, string> = {}
      if ((request.headers()["prefer"] ?? "").includes("count=exact")) {
        headers["content-range"] = `0-${Math.max(rows.length - 1, 0)}/${total}`
      }
      if (request.method() === "HEAD") {
        return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "access-control-expose-headers": "content-range", ...headers } })
      }
      if ((request.headers()["accept"] ?? "").includes("vnd.pgrst.object")) {
        return rows.length === 1
          ? json(route, 200, rows[0], headers)
          : json(route, 406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" })
      }
      return json(route, 200, rows, headers)
    }
    return route.abort("failed") // Realtime websocket and anything else: not available here
  })
  return state
}
