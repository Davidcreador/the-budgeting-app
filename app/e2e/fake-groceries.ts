// The grocery part of the fake Supabase project: a live PGlite database in Node with the real
// migrations, behind PostgREST-shaped requests (e2e/fake-supabase.ts answers the rest). Unlike the
// fixed rows there, ticks sent by the app are really written, so a test can see them arrive.
// Every statement runs as David with row level security, like PostgREST does with his token.
import type { Page } from "@playwright/test"
import { PGlite } from "@electric-sql/pglite"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { DAVID, FAKE_HOST, type FakeSupabase } from "./fake-supabase.ts"

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
/** The suite's fixed instant (30 Nov 2026, 3:41 p. m.): Node's clock never reaches the screen. */
const FIXED = "2026-11-30T21:41:00+00:00"
type Row = Record<string, unknown>

const TABLES = new Set([
  "grocery_lists", "grocery_lists_summary", "grocery_trip_list", "grocery_items", "grocery_pay_period_choices",
  "grocery_stores", "grocery_list_items", "grocery_list_by_store", "grocery_trip_by_store"
])
const RPCS = new Set(["month_grocery_lists", "grocery_suggestions", "grocery_finish_targets", "trip_notes"])

export const groceryDb = async () => {
  const db = new PGlite()
  await db.exec(await readFile(path.join(repo, "supabase/tests/supabase-stubs.sql"), "utf8"))
  const dir = path.join(repo, "supabase/migrations")
  for (const f of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) await db.exec(await readFile(path.join(dir, f), "utf8"))
  await db.query("insert into public.allowed_emails (email, name) values ($1, $2)", [DAVID.email, DAVID.name])
  await db.query("insert into auth.users (id, email) values ($1, $2)", [DAVID.id, DAVID.email])
  /** Rows of a query, as David. */
  const rows = <R = Row>(sql: string, params: ReadonlyArray<unknown> = []): Promise<ReadonlyArray<R>> =>
    db.transaction(async (tx) => {
      await tx.exec("set local role authenticated")
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [DAVID.id])
      return (await tx.query<R>(sql, [...params])).rows
    })
  return { rows, close: () => db.close() }
}
export type GroceryDb = Awaited<ReturnType<typeof groceryDb>>

/** Answers the grocery requests from the database. Install after installFakeSupabase. `ticks`: the updates received, in order. */
export const installFakeGroceries = async (page: Page, fake: FakeSupabase, db: GroceryDb): Promise<{ readonly ticks: ReadonlyArray<string> }> => {
  const ticks: Array<string> = []
  await page.route(`https://${FAKE_HOST}/rest/v1/**`, async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const name = url.pathname.split("/").pop() ?? ""
    const update = request.method() === "PATCH" && name === "grocery_trip_items"
    const args = (url.pathname.includes("/rpc/") ? request.postDataJSON() ?? {} : {}) as Row
    const board = name === "note_board_info" && args.p_trip_id !== null && args.p_trip_id !== undefined
    if (fake.networkDown || request.method() === "OPTIONS" || !(update || board || (request.method() === "GET" && TABLES.has(name)) || RPCS.has(name))) {
      return route.fallback()
    }
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(body) })
    const pin = (r: Row): Row => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, /_at$/.test(k) && v !== null ? FIXED : v]))
    if (update) {
      const id = url.searchParams.get("id")!.slice(3)
      const { checked_at } = request.postDataJSON() as { checked_at: string | null }
      const done = await db.rows<{ id: string; name: string }>("update public.grocery_trip_items set checked_at = $2 where id = $1 returning id, name", [id, checked_at])
      ticks.push(...done.map((d) => `${checked_at === null ? "-" : "+"}${d.name}`))
      return json(done.map((d) => ({ id: d.id })))
    }
    if (url.pathname.includes("/rpc/")) {
      const names = Object.keys(args)
      const call = `public.${name}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")})`
      return json((await db.rows<{ j: Row }>(`select to_jsonb(r) j from ${call} r`, Object.values(args))).map((r) => pin(r.j)))
    }
    const where: Array<string> = []
    const params: Array<unknown> = []
    let order = ""
    for (const [key, value] of url.searchParams) {
      if (key === "order") order = `order by ${value.split(",").map((c) => (c.endsWith(".desc") ? `t.${c.slice(0, -5)} desc` : `t.${c.replace(/\.asc$/, "")}`)).join(", ")}`
      else if (value.startsWith("eq.")) where.push(`t.${key}::text = $${params.push(value.slice(3))}`)
      else if (value.startsWith("in.(")) where.push(`t.${key}::text = any ($${params.push(value.slice(4, -1).split(",").map((v) => v.replace(/"/g, "")))})`)
    }
    const limit = url.searchParams.get("limit")
    const found = await db.rows<{ j: Row }>(
      `select to_jsonb(t) j from public.${name} t ${where.length > 0 ? `where ${where.join(" and ")}` : ""} ${order} ${limit !== null ? `limit ${Number(limit)}` : ""}`,
      params
    )
    const rows = found.map((r) => pin(r.j))
    return json((request.headers()["accept"] ?? "").includes("vnd.pgrst.object") ? rows[0] : rows)
  })
  return { ticks }
}
