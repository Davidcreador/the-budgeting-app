// Phase 5: every screen at 360, 390 and 430 px and at a desktop width: no horizontal overflow,
// no clipped text, tap targets of at least 44 px, a visible focus style, and no axe-core
// (WCAG 2.1 A/AA) violations.
import AxeBuilder from "@axe-core/playwright"
import type { Page } from "@playwright/test"
import { collectErrors, createMonth, expect, localCall, localSql, signInAs, test } from "./fixtures.ts"

const WIDTHS = [360, 390, 430, 1280] as const

interface Screen {
  readonly name: string
  readonly hash: string
  readonly ready: (page: Page) => Promise<void>
}

const heading = (text: string | RegExp) => async (page: Page) => {
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(text)
}

/** Interactive elements smaller than 44 px in both directions (inline links inside text excepted). */
const smallTargets = (page: Page) =>
  page.evaluate(() => {
    const out: Array<string> = []
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [role=switch]"))) {
      const r = el.getBoundingClientRect()
      if (r.width === 0 && r.height === 0) continue
      const style = getComputedStyle(el)
      if (style.visibility === "hidden" || style.display === "none") continue
      if (el.closest("[hidden]")) continue
      const inlineInText = el.tagName === "A" && style.display === "inline" && el.parentElement !== null &&
        (el.parentElement.textContent ?? "").trim().length > (el.textContent ?? "").trim().length
      if (inlineInText) continue
      if (el instanceof HTMLInputElement && el.type === "checkbox") {
        // A checkbox is inside its label row (.check, 46 px): the label is the target.
        const label = el.closest("label")
        if (label !== null && label.getBoundingClientRect().height >= 44) continue
      }
      if (r.height < 44 && r.width < 44 || r.height < 24) {
        out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? el.getAttribute("aria-label") ?? "").trim().slice(0, 40)}" ${Math.round(r.width)}x${Math.round(r.height)}`)
      }
    }
    return out
  })

/** Text cut off by its box (overflow hidden / ellipsis) or the page scrolling sideways. */
const overflow = (page: Page) =>
  page.evaluate(() => {
    const out: Array<string> = []
    const doc = document.scrollingElement!
    if (doc.scrollWidth > window.innerWidth + 1) out.push(`page ${doc.scrollWidth} > ${window.innerWidth}`)
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("main *, nav *, header *"))) {
      if (el.closest(".visually-hidden, [aria-hidden=true], [hidden], canvas")) continue
      const r = el.getBoundingClientRect()
      if (r.width === 0) continue
      if (r.right > window.innerWidth + 1) out.push(`${el.tagName.toLowerCase()}.${el.className} right ${Math.round(r.right)}`)
      const style = getComputedStyle(el)
      if ((style.overflowX === "hidden" || style.textOverflow === "ellipsis") && el.scrollWidth > el.clientWidth + 1 && el.children.length === 0) {
        out.push(`clipped ${el.tagName.toLowerCase()}.${el.className} "${(el.textContent ?? "").slice(0, 30)}"`)
      }
    }
    return out
  })

const axe = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations.map((v) =>
    `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`
  )

test("every screen: axe-core finds no WCAG 2.1 A/AA violations; no overflow or small tap targets at 360, 390, 430 and 1280 px", async ({ page }) => {
  test.setTimeout(360_000)
  const errors = collectErrors(page)
  // Signed out (local sign-in) and the empty state first.
  await page.goto("./?local=1")
  await expect(page.getByTestId("sign-in-David")).toBeVisible()
  const report: Array<string> = []
  const check = async (name: string) => {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 844 })
      await page.waitForTimeout(50)
      for (const v of await overflow(page)) report.push(`${name} @${width}: ${v}`)
      for (const v of await smallTargets(page)) report.push(`${name} @${width}: small target ${v}`)
    }
    await page.setViewportSize({ width: 390, height: 844 })
    for (const v of await axe(page)) report.push(`${name}: axe ${v}`)
  }
  await check("Entrar (local)")
  await signInAs(page, "David")
  await expect(page.getByTestId("empty-state")).toBeVisible()
  await check("Sin meses")

  await createMonth(page, { month: "2026-12", salary: "3975", rate: "436" })
  await page.getByRole("button", { name: "Crear mes" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  const monthId = /#\/mes\/([0-9a-f-]{36})$/.exec(page.url())![1]!
  const [agua] = await localSql<{ id: string }>(page, "select id from public.expenses where name = 'Agua'")
  const extraId = await localCall(page, "addExtraIncome", { monthId, name: "Venta", amountCrc: 50000, receivedOn: "2026-11-30", note: null }) as string
  const [base] = await localSql<{ id: string }>(page, "select id from public.base_expenses where name = 'Agua'")
  await localCall(page, "updateExpense", agua!.id, { amountCrc: 50000 })
  // Notes (phase 8): a board with notes of both colours, three "lista" (folded), one long; and a trip board.
  const noteId = await localCall(page, "addNote", { kind: "month", monthId }, { body: "Aguinaldo llega el 20", color: "yellow" }) as string
  await localCall(page, "addNote", { kind: "month", monthId }, {
    body: "Lista para el banco: colillas de salario, constancia de la CCSS, estado de cuenta, cédulas, carta de la empresa, facturas del carro y preguntar por la tasa fija.",
    color: "blue"
  })
  await localCall(page, "addNote", { kind: "month", monthId }, { body: "¿Cambiamos el plan del cel?", color: "pink" })
  await localCall(page, "setNoteDone", noteId, true)
  // Three "lista" notes: the board folds them behind "Ver listas (3)".
  for (const body of ["Pagar el agua", "Llamar a la muni"]) {
    await localCall(page, "setNoteDone", await localCall(page, "addNote", { kind: "month", monthId }, { body, color: "green" }), true)
  }
  // Súper (phase 11): the usual list; an open list attached to a split, half done, with an unpriced
  // product and a long name; a finished one noted on Comida; a deleted one.
  // Supermarkets (phase 13): one line in each of the three colours, so tints and tags are checked.
  // Two more supermarkets, so the five colours are on the screens; the last one hidden.
  for (const [name, color] of [["Walmart", "green"], ["Auto Mercado", "violet"]] as const) await localCall(page, "addGroceryStore", { name, color })
  const stores = await localCall(page, "listGroceryStores") as ReadonlyArray<{ id: string }>
  await localCall(page, "setGroceryStoreActive", stores[4]!.id, false)
  await localCall(page, "addUsualProduct", { name: "Leche", quantity: "6 cajas", unitPriceCrc: 5400, note: "sin lactosa", storeId: stores[0]!.id })
  await localCall(page, "addUsualProduct", { name: "Papel higiénico de doble hoja", quantity: "12", unitPriceCrc: 1650, note: null, storeId: stores[1]!.id })
  await localCall(page, "addUsualProduct", { name: "Sal", quantity: null, unitPriceCrc: null, note: null, storeId: stores[2]!.id })
  const [pay] = await localSql<{ id: string }>(page, "select id from public.pay_periods where slot = 15")
  const start = (name: string, payPeriodId: string | null) =>
    localCall(page, "createShoppingList", { name, payPeriodId, from: "usual", copyOf: null }) as Promise<string>
  const list = await start("La quincena y lo del cumpleaños de Sofi en la casa", pay!.id)
  const finished = await start("Semana 1", pay!.id)
  const deleted = await start("De más", null)
  await localCall(page, "deleteShoppingList", deleted)
  const [shopLine] = await localSql<{ id: string }>(page, "select id from public.grocery_trip_items where trip_id = $1 and name = 'Leche'", [list])
  await localCall(page, "setLineChecked", shopLine!.id, true)
  const [comida] = await localSql<{ id: string }>(page, "select id from public.expenses where name = 'Comida' and pay_period_id = $1", [pay!.id])
  await localCall(page, "finishShoppingList", finished, { paidCrc: 21000, expenseId: comida!.id, newExpense: null })
  const [usual] = await localSql<{ id: string }>(page, "select id from public.grocery_items where name = 'Leche'")
  const tripNote = await localCall(page, "addNote", { kind: "trip", tripId: list }, { body: "Pasar por la farmacia", color: "green" }) as string

  // The assistant (phase 10): a conversation with an answer, a change made and one waiting for "Aprobar"; one memory.
  const conversation = await localCall(page, "getAssistantConversation") as { id: string }
  await localCall(page, "saveAssistantConversation", conversation.id, [
    { role: "user", content: "¿Cómo vamos este mes?" },
    { role: "assistant", content: [{ type: "tool_use", id: "a", name: "get_overview", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "{}" }] },
    { role: "assistant", content: [
      { type: "text", text: "En **Diciembre 2026** van bien.\nLa quincena del 30 es la más cargada." },
      { type: "tool_use", id: "b", name: "add_expense", input: {} }
    ] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "b", content: "{}" }] },
    { role: "assistant", content: [{ type: "tool_use", id: "c", name: "add_expense", input: {} }] }
  ], {
    b: "Agregar el gasto «Clases de natación» por ₡25.000 en Diciembre 2026, quincena del 15.",
    c: "Agregar el gasto «Marchamo» por ₡180.000 en Diciembre 2026, quincena del 30, y repetirlo cada mes."
  })
  await localCall(page, "addAssistantMemory", "El aguinaldo se usa primero para el marchamo y lo que sobra va al ahorro de vacaciones.")

  const screens: ReadonlyArray<Screen> = [
    { name: "Mes", hash: `#/mes/${monthId}`, ready: heading("Diciembre 2026") },
    { name: "Nuevo mes", hash: "#/nuevo-mes", ready: heading("Nuevo mes") },
    { name: "Agregar gasto", hash: `#/mes/${monthId}/agregar?slot=30`, ready: heading("Agregar gasto") },
    { name: "Editar gasto", hash: `#/mes/${monthId}/gasto/${agua!.id}`, ready: heading("Editar gasto") },
    { name: "Agregar extra", hash: `#/mes/${monthId}/extra`, ready: heading("Agregar extra") },
    { name: "Editar extra", hash: `#/mes/${monthId}/extra/${extraId}`, ready: heading(/extra/i) },
    { name: "Tipo de cambio real", hash: `#/mes/${monthId}/tipo-de-cambio`, ready: heading(/Tipo de cambio real/) },
    { name: "Editar mes", hash: `#/mes/${monthId}/editar`, ready: heading("Editar mes") },
    { name: "Historial", hash: `#/mes/${monthId}/historial`, ready: heading(/Historial/) },
    { name: "Cerrar mes", hash: `#/mes/${monthId}/cerrar`, ready: heading("Cerrar mes") },
    { name: "Contra el mes anterior", hash: `#/mes/${monthId}/comparar`, ready: heading(/Contra el mes anterior/) },
    { name: "Todos los meses", hash: "#/meses", ready: heading(/meses/i) },
    { name: "Gastos base", hash: `#/gastos-base?mes=${monthId}`, ready: heading("Gastos base") },
    { name: "Editar gasto base", hash: `#/gastos-base/${base!.id}?mes=${monthId}`, ready: heading(/gasto base/i) },
    { name: "Nuevo gasto base", hash: `#/gastos-base/nuevo?mes=${monthId}`, ready: heading(/gasto base/i) },
    { name: "Súper", hash: "#/super", ready: async (p) => { await expect(p.getByTestId("open-list")).toBeVisible() } },
    { name: "Nueva lista", hash: "#/super/nueva", ready: async (p) => { await expect(p.getByTestId("pay-choice")).toHaveCount(3) } },
    { name: "Lista abierta", hash: `#/super/${list}`, ready: async (p) => {
      await expect(p.getByTestId("shop-line")).toHaveCount(3)
      await p.getByRole("textbox", { name: "Producto", exact: true }).fill("caf")
      await expect(p.getByRole("checkbox")).toBeVisible()
      await expect(p.getByRole("combobox", { name: "Supermercado" })).toBeVisible()
    } },
    { name: "Lista terminada", hash: `#/super/${finished}`, ready: async (p) => { await expect(p.getByTestId("finished-summary")).toBeVisible() } },
    { name: "Lista eliminada", hash: `#/super/${deleted}`, ready: async (p) => { await expect(p.getByTestId("list-deleted")).toBeVisible() } },
    { name: "Editar lista", hash: `#/super/${list}/editar`, ready: async (p) => {
      await p.getByRole("button", { name: "Eliminar lista" }).click()
      await expect(p.getByTestId("confirm-delete-list")).toBeVisible()
    } },
    { name: "Terminar compra", hash: `#/super/${list}/terminar`, ready: async (p) => {
      await p.getByRole("textbox", { name: /Cuánto pagó/ }).fill("20000")
      await p.getByTestId("finish-target").filter({ hasText: "Un gasto nuevo" }).click()
      await expect(p.getByRole("textbox", { name: "Nombre del gasto" })).toBeVisible()
    } },
    { name: "Producto de una lista", hash: `#/super/${list}/producto/${shopLine!.id}`, ready: async (p) => { await expect(p.getByRole("button", { name: "Guardar cambios" })).toBeVisible() } },
    { name: "Gasto con sus listas", hash: `#/mes/${monthId}/gasto/${comida!.id}`, ready: async (p) => { await expect(p.getByTestId("expense-lists")).toBeVisible() } },
    { name: "Terminadas", hash: "#/super/terminadas", ready: async (p) => { await expect(p.getByTestId("list-row")).toBeVisible() } },
    { name: "Eliminadas", hash: "#/super/eliminadas", ready: async (p) => { await expect(p.getByTestId("list-row")).toBeVisible() } },
    { name: "La lista de siempre", hash: "#/super/lista", ready: async (p) => { await expect(p.getByTestId("usual-product")).toHaveCount(3) } },
    { name: "Supermercados", hash: "#/super/supermercados", ready: async (p) => { await expect(p.getByTestId("store")).toHaveCount(5) } },
    { name: "Agregar supermercado", hash: "#/super/supermercados/nuevo", ready: heading("Agregar supermercado") },
    { name: "Supermercado", hash: `#/super/supermercados/${stores[4]!.id}`, ready: async (p) => { await expect(p.getByRole("button", { name: "Guardar cambios" })).toBeVisible() } },
    { name: "Agregar a la lista de siempre", hash: "#/super/lista/nuevo", ready: heading("Agregar producto") },
    { name: "Producto de la lista de siempre", hash: `#/super/lista/${usual!.id}`, ready: async (p) => { await expect(p.getByRole("button", { name: "Guardar cambios" })).toBeVisible() } },
    { name: "Nueva nota (mes)", hash: `#/mes/${monthId}/notas/nueva`, ready: heading("Nueva nota") },
    { name: "Nota (mes, lista)", hash: `#/mes/${monthId}/notas/${noteId}`, ready: heading("Nota") },
    { name: "Nueva nota (lista)", hash: `#/super/${list}/notas/nueva`, ready: heading("Nueva nota") },
    { name: "Nota (lista)", hash: `#/super/notas/${tripNote}`, ready: heading("Nota") },
    { name: "Más", hash: "#/mas", ready: heading("Más") },
    { name: "Asistente", hash: "#/asistente", ready: async (p) => { await expect(p.getByTestId("chat-proposal")).toBeVisible() } },
    { name: "Asistente, ajustes", hash: "#/asistente/ajustes", ready: async (p) => { await expect(p.getByTestId("assistant-memory-row")).toBeVisible() } },
    { name: "No encontrada", hash: "#/no-existe", ready: heading("Página no encontrada") }
  ]
  for (const screen of screens) {
    await page.goto(`./?local=1${screen.hash}`)
    await screen.ready(page)
    await page.waitForTimeout(150)
    await check(screen.name)
  }
  console.log(report.join("\n"))
  expect(report).toEqual([])
  expect(errors).toEqual([])
})

test("keyboard focus is visible everywhere: the same 3 px outline on links, buttons, toggles and fields", async ({ page }) => {
  await signInAs(page, "David")
  await createMonth(page, { month: "2026-12", salary: "3975", rate: "436" })
  // Nuevo mes fields first, then Mes.
  const styles: Array<string> = []
  const tabAndRead = async (times: number) => {
    for (let i = 0; i < times; i++) {
      await page.keyboard.press("Tab")
      styles.push(await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null
        if (el === null || el === document.body) return "body"
        const s = getComputedStyle(el)
        return `${el.tagName.toLowerCase()}${(el as HTMLInputElement).type ? "." + (el as HTMLInputElement).type : ""}${el.getAttribute("role") !== null ? `[${el.getAttribute("role")}]` : ""} ${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`
      }))
    }
  }
  await tabAndRead(8)
  await page.getByRole("button", { name: "Crear mes" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  await tabAndRead(16)
  const focused = styles.filter((s) => s !== "body")
  expect(focused.length).toBeGreaterThan(15)
  for (const s of focused) expect(s, s).toMatch(/ solid 3px rgb\(29, 78, 137\)$/)
  // Links, buttons and inputs were all among them.
  expect(focused.some((s) => s.startsWith("a "))).toBe(true)
  expect(focused.some((s) => s.startsWith("button"))).toBe(true)
  expect(focused.some((s) => s.startsWith("input"))).toBe(true)
})
