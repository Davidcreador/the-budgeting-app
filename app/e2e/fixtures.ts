// Shared e2e helpers.
//  - `app` opens the app in local mode on a fresh database (new context = new IndexedDB).
//  - `shot` saves a phone-sized screenshot under docs/evidence/phase-1/ (`shotIn(phase)` for others).
//  - `localSql` / `localCall` use LocalBackend's inspector (window.__presupuestoLocal) to read
//    the in-browser database behind the screen, or call a Backend method as the signed-in user.
//  - `sqlTruth` runs the same migrations on PGlite in Node and returns what the database
//    views say, so UI numbers are asserted against the SQL, not against constants.
import { expect, type Page, test as base } from "@playwright/test"
import { readdir, readFile, writeFile } from "node:fs/promises"
import { PNG } from "pngjs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { PGlite } from "@electric-sql/pglite"

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, "..", "..")
export const EVIDENCE_DIR = path.join(repo, "docs", "evidence", "phase-1")

/**
 * Two runs can differ by antialiasing noise only (a value of 1 or 2 in a few corner pixels
 * of rounded borders): then the committed file is kept, so a second run leaves git clean.
 * The edges of the tilted paper notes and of small rounded marks can differ by 3 to 8 instead,
 * in a dozen pixels: up to 40 such pixels in the whole picture are noise too (nothing one
 * could see is that small).
 * Any real change (a larger difference, or more than 0.2 % of the pixels) is written.
 */
const sameWithinNoise = async (file: string, next: Buffer): Promise<boolean> => {
  let previous: Buffer
  try {
    previous = await readFile(file)
  } catch {
    return false
  }
  const a = PNG.sync.read(previous)
  const b = PNG.sync.read(next)
  if (a.width !== b.width || a.height !== b.height) return false
  let differing = 0
  let edges = 0
  for (let i = 0; i < a.data.length; i += 4) {
    const d = Math.max(
      Math.abs(a.data[i]! - b.data[i]!),
      Math.abs(a.data[i + 1]! - b.data[i + 1]!),
      Math.abs(a.data[i + 2]! - b.data[i + 2]!)
    )
    if (d > 8 || (d > 2 && ++edges > 40)) return false
    if (d > 0) differing++
  }
  return differing <= (a.width * a.height) / 500
}

export const shotIn = (phase: string) => async (page: Page, name: string, fullPage = true) => {
  await page.evaluate(() => document.fonts.ready)
  // No focus ring or hover in committed screenshots: whether a field still has focus when the
  // picture is taken depends on timing, and the pictures must be the same on every run.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.mouse.move(0, 0)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const file = path.join(repo, "docs", "evidence", phase, `${name}.png`)
  // Frozen: a picture taken in the middle of a CSS animation (the voice panel) would change on every run.
  const png = await page.screenshot({ fullPage, animations: "disabled" })
  if (!(await sameWithinNoise(file, png))) await writeFile(file, png)
}

export const shot = shotIn("phase-1")

/** SQL against the browser's local database (as the owner: bypasses RLS and the app). */
export const localSql = async <R = Record<string, unknown>>(page: Page, query: string, params: ReadonlyArray<unknown> = []) =>
  (await page.evaluate(
    ([q, p]) => (window as unknown as { __presupuestoLocal: { sql: (q: string, p: ReadonlyArray<unknown>) => Promise<unknown> } })
      .__presupuestoLocal.sql(q, p),
    [query, params] as const
  )) as ReadonlyArray<R>

/** Waits until the browser's local database has written everything to IndexedDB (before a reload). */
export const localPersist = async (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __presupuestoLocal: { persist: () => Promise<void> } }).__presupuestoLocal.persist()
  )

/** A Backend method run as the signed-in user, like the app does (the app refreshes). */
export const localCall = async (page: Page, method: string, ...args: ReadonlyArray<unknown>) =>
  page.evaluate(
    ([m, a]) => (window as unknown as { __presupuestoLocal: { call: (m: string, ...a: ReadonlyArray<unknown>) => Promise<unknown> } })
      .__presupuestoLocal.call(m, ...a),
    [method, args] as const
  )

/**
 * A Backend method run as the OTHER person (LocalBackend inspector `callAs`): the signed-in
 * screen is not told by the app; it hears about it only through the local realtime path
 * (NOTIFY on public.changes), like a change made on the other phone.
 */
export const localCallAs = async (page: Page, who: "David" | "Pau", method: string, ...args: ReadonlyArray<unknown>) =>
  page.evaluate(
    ([w, m, a]) =>
      (window as unknown as {
        __presupuestoLocal: { callAs: (w: string, m: string, ...a: ReadonlyArray<unknown>) => Promise<unknown> }
      }).__presupuestoLocal.callAs(w, m, ...a),
    [who, method, args] as const
  )

/** Signs in as `who`, creates Diciembre 2026 (3975 × 436) and returns its id. */
export const createDecember = async (page: Page, who: "David" | "Pau" = "David") => {
  await signInAs(page, who)
  await createMonth(page, { month: "2026-12", salary: "3975", rate: "436" })
  await page.getByRole("button", { name: "Crear mes" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  const id = /#\/mes\/([0-9a-f-]{36})$/.exec(page.url())?.[1]
  if (id === undefined) throw new Error(`no month id in ${page.url()}`)
  return id
}

/** Errors the page throws. PGlite logs one harmless ErrnoError while creating a new IndexedDB store. */
export const collectErrors = (page: Page): Array<string> => {
  const errors: Array<string> = []
  page.on("pageerror", (e) => {
    if (e.name !== "ErrnoError") errors.push(`${e.name}: ${e.message}`)
  })
  return errors
}

export const signInAs = async (page: Page, name: "David" | "Pau") => {
  await page.goto("./?local=1")
  await page.getByTestId(`sign-in-${name}`).click()
  await expect(page.getByTestId("current-user")).toHaveText(name)
}

const thirtiethBefore = (yearMonth: string): string => {
  const [y, m] = yearMonth.split("-").map(Number) as [number, number]
  const last = new Date(Date.UTC(y, m - 1, 0))
  last.setUTCDate(Math.min(30, last.getUTCDate()))
  return last.toISOString().slice(0, 10)
}

export const createMonth = async (page: Page, options: { month: string; salary: string; rate: string }) => {
  await page.getByRole("link", { name: "Nuevo mes" }).first().click()
  await expect(page.getByRole("heading", { name: "Nuevo mes" })).toBeVisible()
  await page.getByLabel("Mes", { exact: true }).fill(options.month)
  // The app suggests the 1st and the 15th (phase-12.spec.ts). These tests keep the first half paid
  // on the 30th of the month before, which is just as valid and tells the two halves apart.
  await page.getByLabel("Pago del 30").fill(thirtiethBefore(options.month))
  await page.getByLabel("Salario (USD)").fill(options.salary)
  await page.getByLabel("Tipo de cambio BAC").fill(options.rate)
  await expect(page.getByTestId("base-checklist").getByRole("checkbox")).toHaveCount(12)
}

export interface SqlTruth {
  readonly salaryCrc: number
  readonly totalExpensesSalary: number
  readonly remaining: number
  readonly splits: ReadonlyArray<{ readonly slot: number; readonly totalPlanned: number; readonly leftToPay: number }>
}

/** The database's own numbers for a month created from the seeded base (migrations + seed, as David). */
export const sqlTruth = async (input: { periodStart: string; salary: number; rate: number }): Promise<SqlTruth> => {
  const db = new PGlite()
  try {
    await db.exec(await readFile(path.join(repo, "supabase/tests/supabase-stubs.sql"), "utf8"))
    const dir = path.join(repo, "supabase/migrations")
    for (const f of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
      await db.exec(await readFile(path.join(dir, f), "utf8"))
    }
    await db.exec(await readFile(path.join(repo, "supabase/seed.sql"), "utf8"))
    const david = "00000000-0000-4000-8000-00000000da71"
    await db.exec(`insert into public.allowed_emails (email, name) values ('david@local.test', 'David')`)
    await db.query(`insert into auth.users (id, email) values ($1, 'david@local.test')`, [david])
    return await db.transaction(async (tx) => {
      await tx.exec("set local role authenticated")
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [david])
      const id = (await tx.query<{ id: string }>(
        `select public.create_month_from_base('x', $1::date, $2, $3, null, ($1::date - 1), ($1::date + 14)) as id`,
        [input.periodStart, input.salary, input.rate]
      )).rows[0]!.id
      const s = (await tx.query<{ salary_crc: number; total: number; remaining: number }>(
        "select salary_crc::float8 as salary_crc, total_expenses_salary::float8 as total, remaining::float8 as remaining from public.month_summary where month_id = $1",
        [id]
      )).rows[0]!
      const splits = (await tx.query<{ slot: number; total: number; left: number }>(
        "select slot, total_planned::float8 as total, left_to_pay::float8 as left from public.pay_period_summary where month_id = $1 order by sort_order",
        [id]
      )).rows
      return {
        salaryCrc: s.salary_crc,
        totalExpensesSalary: s.total,
        remaining: s.remaining,
        splits: splits.map((r) => ({ slot: r.slot, totalPlanned: r.total, leftToPay: r.left }))
      }
    })
  } finally {
    await db.close()
  }
}

/** "₡1.733.100" the way the app formats colones. */
export const colones = (n: number) =>
  `${n < 0 ? "-" : ""}₡${String(Math.abs(Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`

/**
 * Every test starts its clock at the same instant: 30 Nov 2026, 3:41 p. m. in Costa Rica.
 * `page.clock.setSystemTime` sets `Date` in the page and lets it run on from there; PGlite
 * takes its `now()` from the page's `Date`, so the database clock starts there too. Times on
 * screen (minutes) and "current month" rules (base expense propagation) are then the same on
 * every run, whatever day the suite runs. Move it with `setClock(page, "16:05")`.
 *
 * Why not `setFixedTime` (a frozen clock): PGlite persists to IndexedDB through Emscripten's
 * IDBFS, which only stores a file whose mtime changed. With a frozen clock every mtime is the
 * same, nothing after the first sync is stored, and the data is gone after a reload.
 * What still varies between runs: seconds and milliseconds of stored timestamps (never shown),
 * and ids (uuids, never shown). A test that ran past a minute boundary before a screenshot
 * would show a different minute; every screenshot is taken within the first minute.
 */
export const FIXED_DAY = "2026-11-30"
export const FIXED_NOW = new Date(`${FIXED_DAY}T15:41:00-06:00`)

/** Moves the fixed clock to another time of the same day (or `day`), Costa Rica time. */
export const setClock = async (page: Page, hhmm: string, day: string = FIXED_DAY) =>
  page.clock.setSystemTime(new Date(`${day}T${hhmm}:00-06:00`))

export const test = base.extend({
  page: async ({ page }, use) => {
    await page.clock.setSystemTime(FIXED_NOW)
    await use(page)
  }
})
export { expect }
