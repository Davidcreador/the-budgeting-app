// Phase 11 e2e: "Súper" as shopping lists. Made on purpose, as many as wanted, each with its own
// progress and total (always in view), attached to a pay split and seen on the month, started
// empty, from the usual list or as a copy, finished onto the budget, deleted and restored.
// Production build, LocalBackend; screen AND database checked. The offline part is in
// phase-11-supabase.spec.ts. Screenshots: docs/evidence/phase-11/.
import type { Page } from "@playwright/test"
import { collectErrors, colones, createDecember, expect, localCall, localCallAs, localPersist, localSql, setClock, shotIn, signInAs, test } from "./fixtures.ts"
import { fakeAssistant, resultsOf, say, use } from "./fake-assistant.ts"
import { card, h1, line, listInDb, newList, product, seedUsual, tick } from "./lists.ts"

const shot = shotIn("phase-11")
const NOTHING = { paidCrc: null, expenseId: null, newExpense: null }

/** Twelve usual products, two without a price: longer than the phone's screen. ₡48.400. */
const USUAL = [
  ["Arroz", "2", 1600], ["Frijoles", "1 kg", 1900], ["Huevos", "cartón de 30", 4500], ["Leche", "6", 900, "sin lactosa"],
  ["Papel higiénico", "12 rollos", 7900], ["Café", "500 g", 5200], ["Aceite", null, 2600], ["Pollo", "2 kg", 7800],
  ["Sal", null, null], ["Detergente", "1", 6900], ["Bananos", "12", null], ["Pan", "2", 1500]
] as const

/** Counts touches from here on. */
const countTaps = async (page: Page) => {
  await page.evaluate(() => {
    const w = window as unknown as { __taps: number }
    w.__taps = 0
    // `detail` is 0 for the click the browser makes when Enter submits a form: that is typing.
    document.addEventListener("click", (e) => { if (e.isTrusted && e.detail > 0) w.__taps++ }, true)
  })
  return () => page.evaluate(() => (window as unknown as { __taps: number }).__taps)
}
const pick = (page: Page, text: string) => page.getByTestId("finish-target").filter({ hasText: text })
const paidField = (page: Page) => page.getByRole("textbox", { name: "¿Cuánto pagó en caja? (opcional)" })
const payPeriod = async (page: Page, slot: 30 | 15) =>
  (await localSql<{ id: string }>(page, "select id from public.pay_periods where slot = $1 order by pay_date limit 1", [slot]))[0]!.id
const make = (page: Page, name: string, payPeriodId: string | null = null, from: "empty" | "usual" = "empty") =>
  localCall(page, "createShoppingList", { name, payPeriodId, from, copyOf: null }) as Promise<string>
const put = (page: Page, list: string, name: string, unitPriceCrc: number | null = null) =>
  localCall(page, "addToShoppingList", list, { name, quantity: null, unitPriceCrc, note: null }, false) as Promise<string>

test("nothing opens by itself; the first list, empty, written by hand: three things in seven taps", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  const taps = await countTaps(page)
  await page.getByTestId("tab-super").click()
  await expect(h1(page)).toHaveText("Súper")
  await expect(page.getByTestId("lists-empty")).toContainText("Haga su primera lista")
  await expect(page.getByTestId("new-list")).toHaveCount(1)
  expect(await localSql(page, "select 1 from public.grocery_trips")).toEqual([])
  await shot(page, "01-empty", false)

  await page.getByTestId("new-list").click()
  await expect(page.getByTestId("start-usual")).toHaveCount(0) // there is no usual list yet
  await page.getByTestId("start-empty").click()
  await expect(h1(page)).toHaveText("Compra del 30 nov")
  await expect(page.getByTestId("list-empty")).toHaveText("Todavía no hay productos. Escriba el primero arriba.")
  await product(page).click()
  // The field empties and keeps the keyboard, so the next one can be written at once.
  for (const name of ["Queque", "Candelas", "Hielo"]) {
    await page.keyboard.type(name)
    await page.getByRole("button", { name: "Agregar", exact: true }).click()
    await expect(product(page)).toBeFocused()
    await expect(product(page)).toHaveValue("")
  }
  await expect(page.getByTestId("shop-line")).toHaveCount(3)
  expect(await taps()).toBe(7)
  await page.keyboard.type("Vasos")
  await page.keyboard.press("Enter") // the phone keyboard's own key
  await expect(page.getByTestId("shop-line")).toHaveCount(4)
  expect(await taps()).toBe(7)
  await expect(page.getByTestId("list-unpriced")).toHaveText("+ 4 productos sin precio")
  await shot(page, "02-written-by-hand", false)

  // The back gesture goes to the lists, not to the form that made it.
  await page.goBack()
  await expect(page.getByTestId("open-list")).toHaveCount(1)
  await expect(page.getByTestId("open-list").getByTestId("list-progress")).toHaveText("0 de 4 en el carrito · 4 productos sin precio")
  expect(errors).toEqual([])
})

test("the usual list as the template, in three taps; the total stays in view while scrolling and follows every change, unpriced products said", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  await seedUsual(page, USUAL)
  const taps = await countTaps(page)
  await page.getByTestId("tab-super").click()
  await page.getByTestId("new-list").click()
  await expect(page.getByTestId("start-usual")).toContainText("Usar la lista de siempre12 productos · ₡48.400.")
  await expect(page.getByTestId("start-empty")).toContainText("Empezar vacía")
  await expect(page.getByTestId("start-copy")).toHaveCount(0) // nothing to copy yet
  await expect(page.getByTestId("pay-choice")).toHaveText([/^Sin asignar/, /^Pago 30.*30 noviembre · Diciembre 2026/, /^Pago 15.*15 diciembre · Diciembre 2026/])
  await shot(page, "03-new-list", false)
  await page.getByTestId("start-usual").click()
  await expect(page.getByTestId("shop-line")).toHaveCount(12)
  expect(await taps()).toBe(3)
  const id = /([0-9a-f-]{36})$/.exec(page.url())![1]!

  const bar = page.getByTestId("list-bar")
  /** The bar is on screen, on top of the list, and says what the database says. */
  const barAgrees = async () => {
    const s = await listInDb(page, id)
    await expect(page.getByTestId("list-total")).toHaveText(colones(s.total))
    await expect(page.getByTestId("list-in-cart")).toHaveText(colones(s.cart))
    await expect(page.getByTestId("list-left")).toHaveText(colones(s.left))
    await expect(page.getByTestId("list-progress")).toHaveText(`${s.c} de ${s.n} en el carrito`)
    await expect(page.getByTestId("list-unpriced")).toHaveText(`+ ${s.u} ${s.u === 1 ? "producto" : "productos"} sin precio`)
    const inView = await page.getByTestId("list-total").evaluate((el) => {
      const r = el.getBoundingClientRect()
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      return r.top >= 0 && r.bottom <= window.innerHeight && el.contains(top)
    })
    expect(inView).toBe(true)
    return s
  }
  expect(await barAgrees()).toMatchObject({ n: 12, c: 0, u: 2, total: 48400, cart: 0, left: 48400 })
  await expect(line(page, "Sal").getByTestId("line-price")).toHaveText("sin precio")

  await page.evaluate(() => window.scrollTo(0, 460))
  await expect.poll(async () => Math.round((await bar.boundingBox())!.y)).toBe(0)
  // Touching anywhere on the line ticks it: here, the name.
  await line(page, "Pollo").locator(".row__name").click()
  await expect(page.getByTestId("in-cart").getByTestId("shop-line")).toHaveCount(1)
  await line(page, "Pan").getByTestId("line-toggle").click()
  await expect(page.getByTestId("in-cart").getByTestId("shop-line")).toHaveCount(2)
  await line(page, "Sal").getByTestId("line-toggle").click()
  await expect(page.getByTestId("in-cart").getByTestId("shop-line")).toHaveCount(3)
  expect(await barAgrees()).toMatchObject({ c: 3, u: 2, cart: 10800, left: 37600 })
  await page.evaluate(() => window.scrollTo(0, 460))
  await shot(page, "04-total-while-scrolling", false)

  // Pau, on her phone: a price for one that had none, one more of another, one ticked.
  const ids = Object.fromEntries((await localSql<{ id: string; name: string }>(page, "select id, name from public.grocery_trip_items")).map((r) => [r.name, r.id]))
  await localCallAs(page, "Pau", "updateShoppingLine", ids.Bananos, { name: "Bananos", quantity: "12", unitPriceCrc: 100, note: null })
  await localCallAs(page, "Pau", "updateShoppingLine", ids.Leche, { name: "Leche", quantity: "8", unitPriceCrc: 900, note: "sin lactosa" })
  await localCallAs(page, "Pau", "setLineChecked", ids.Arroz, true)
  await expect(line(page, "Arroz").getByTestId("line-detail")).toHaveText("2 × ₡1.600 · Pau")
  expect(await barAgrees()).toMatchObject({ c: 4, u: 1, total: 51400, cart: 14000, left: 37400 })

  // A last one: nothing without a price any more, and the note goes.
  await localCallAs(page, "Pau", "updateShoppingLine", ids.Sal, { name: "Sal", quantity: null, unitPriceCrc: 600, note: null })
  await expect(page.getByTestId("list-unpriced")).toHaveCount(0)
  await expect(page.getByTestId("list-total")).toHaveText("₡52.000")

  // What is in the usual list did not change; products can still be written by hand.
  expect((await localSql(page, "select sum(price_crc)::int s from public.grocery_items"))[0]!.s).toBe(48400)
  await page.evaluate(() => window.scrollTo(0, 0))
  await product(page).fill("Hielo")
  await page.keyboard.press("Enter")
  await expect(line(page, "Hielo")).toBeVisible()
  expect(errors).toEqual([])
})

test("several lists at once, by David and Pau, each with its own progress; the other person's ticks arrive live on the lists and on the open list", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  await seedUsual(page, USUAL)
  const shop = await newList(page, { from: "usual", name: "La quincena", pay: "Pago 15" })
  await tick(page, "Arroz")
  await tick(page, "Huevos")
  await expect(page.getByTestId("list-progress")).toHaveText("2 de 12 en el carrito")
  await page.getByTestId("tab-super").click()
  await page.getByRole("button", { name: "Cambiar a Pau" }).click()
  await expect(page.getByTestId("current-user")).toHaveText("Pau")
  const party = await newList(page, { from: "empty", name: "Cumpleaños de Sofi" })
  await put(page, party, "Queque", 9000)
  const candles = await put(page, party, "Candelas")
  await tick(page, "Queque")
  await expect(page.getByTestId("list-progress")).toHaveText("1 de 2 en el carrito")

  await page.getByTestId("tab-super").click()
  await expect(page.getByTestId("open-lists").getByRole("heading")).toHaveText("Listas abiertas (2)")
  await expect(page.getByTestId("open-list").getByTestId("list-name")).toHaveText(["Cumpleaños de Sofi", "La quincena"])
  await expect(card(page, "Cumpleaños").getByTestId("list-progress")).toHaveText("1 de 2 en el carrito · 1 producto sin precio")
  await expect(card(page, "Cumpleaños").getByTestId("list-pay")).toHaveText("Sin asignar")
  await expect(card(page, "La quincena").getByTestId("list-progress")).toHaveText("2 de 12 en el carrito · 2 productos sin precio")
  await expect(card(page, "La quincena").getByTestId("list-pay")).toHaveText("Pago 15 · 15 diciembre")
  await expect(card(page, "La quincena").getByTestId("list-amount")).toHaveText("₡48.400")
  await shot(page, "05-several-lists", false)
  expect(await localSql(page, "select t.name, p.name who from public.grocery_trips t join public.profiles p on p.id = t.created_by order by t.created_at"))
    .toEqual([{ name: "La quincena", who: "David" }, { name: "Cumpleaños de Sofi", who: "Pau" }])

  // David, on his phone, while Pau looks at the lists, then at the open one. No reload.
  await page.evaluate(() => { (window as unknown as { __marker: number }).__marker = 7 })
  await localCallAs(page, "David", "setLineChecked", candles, true)
  await expect(card(page, "Cumpleaños").getByTestId("list-progress")).toHaveText("2 de 2 en el carrito · 1 producto sin precio")
  await card(page, "La quincena").click()
  await expect(page.getByTestId("in-cart").getByTestId("shop-line")).toHaveCount(2)
  const [milk] = await localSql<{ id: string }>(page, "select id from public.grocery_trip_items where trip_id = $1 and name = 'Leche'", [shop])
  await localCallAs(page, "David", "setLineChecked", milk!.id, true)
  await expect(page.getByTestId("in-cart").getByTestId("shop-line")).toHaveCount(3)
  await expect(line(page, "Leche").getByTestId("line-detail")).toHaveText("6 × ₡900 · David")
  await localCallAs(page, "David", "addToShoppingList", shop, { name: "Tortillas", quantity: null, unitPriceCrc: 1200, note: null }, false)
  await expect(line(page, "Tortillas")).toBeVisible()
  await expect(page.getByTestId("list-total")).toHaveText("₡49.600")
  await expect(page.getByTestId("update-notice")).toHaveCount(0) // grocery changes are not announced
  expect(await page.evaluate(() => (window as unknown as { __marker?: number }).__marker)).toBe(7)
  expect(errors).toEqual([])
})

test("a list in a part of the month: attach, change and leave it; the month shows it in that split, apart from the totals", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  const numbers = () => localSql(page, `select (select remaining::int from public.month_summary where month_id = $1) r,
    (select json_agg(row_to_json(p) order by p.slot) from (select slot, total_planned, total_paid, left_to_pay from public.pay_period_summary where month_id = $1) p) s`, [monthId])
  const before = await numbers()
  const id = await newList(page, { from: "empty", name: "La quincena" })
  await put(page, id, "Pollo", 7800)
  await expect(page.getByTestId("list-pay")).toHaveText("Sin asignar a un pago")
  await page.getByTestId("edit-list").click()
  await expect(h1(page)).toHaveText("Editar lista")
  await page.getByTestId("pay-choice").filter({ hasText: "Pago 30" }).click()
  await shot(page, "06-attach", false)
  await page.getByRole("button", { name: "Guardar" }).click()
  await expect(page.getByTestId("list-pay")).toHaveText("Pago 30 · 30 noviembre")

  // On the month: in the split of the 30th, with a link; no number of the budget moves.
  await page.getByTestId("tab-month").click()
  const row = page.getByTestId("split-30").getByTestId("split-list")
  await expect(row).toContainText("La quincena")
  await expect(row).toContainText("Abierta · 0 de 1 en el carrito")
  await expect(row).toContainText("₡7.800estimado")
  await expect(page.getByTestId("split-lists")).toContainText("aparte de los totales")
  await expect(page.getByTestId("split-15").getByTestId("split-list")).toHaveCount(0)
  expect(await numbers()).toEqual(before)
  await shot(page, "07-month-with-list")
  await row.click()
  await expect(h1(page)).toHaveText("La quincena")

  // Changed to the 15th, then to none.
  await page.getByTestId("edit-list").click()
  await expect(page.getByTestId("pay-choice").filter({ hasText: "Pago 30" })).toHaveAttribute("aria-pressed", "true")
  await page.getByTestId("pay-choice").filter({ hasText: "Pago 15" }).click()
  await page.getByRole("button", { name: "Guardar" }).click()
  await expect(page.getByTestId("list-pay")).toHaveText("Pago 15 · 15 diciembre")
  await page.getByTestId("tab-month").click()
  await expect(page.getByTestId("split-15").getByTestId("split-list")).toHaveCount(1)
  await expect(page.getByTestId("split-30").getByTestId("split-list")).toHaveCount(0)
  await localCallAs(page, "Pau", "updateShoppingList", id, { name: "La quincena", payPeriodId: null }) // Pau leaves it unattached
  await expect(page.getByTestId("split-list")).toHaveCount(0)
  expect((await listInDb(page, id)).slot).toBe(null)

  // A closed month is not offered; the list that was in it says so and can be moved out.
  await localCall(page, "updateShoppingList", id, { name: "La quincena", payPeriodId: await payPeriod(page, 30) })
  await localCall(page, "closeMonth", monthId)
  await page.goto(`./?local=1#/super/${id}`)
  await expect(page.getByTestId("list-pay")).toHaveText("Pago 30 · 30 noviembre · mes cerrado")
  await page.getByTestId("edit-list").click()
  await expect(page.getByTestId("pay-choice")).toHaveText([/^Sin asignar/, /^Pago 30.*ya cerrado$/])
  await page.getByTestId("pay-choice").first().click()
  await page.getByRole("button", { name: "Guardar" }).click()
  await expect(page.getByTestId("list-pay")).toHaveText("Sin asignar a un pago")
  expect(errors).toEqual([])
})

test("adding: suggestions from the usual list and from earlier lists, one tap each; 'siempre'; a product twice is refused and says so", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  await seedUsual(page, [["Café", "500 g", 5200], ["Arroz", "2", 1600]])
  const old = await make(page, "De antes")
  await put(page, old, "Carbón", 3000)
  await localCall(page, "finishShoppingList", old, NOTHING)
  await newList(page, { from: "empty" })
  // An empty list offers what the house knows, the usual products first.
  await expect(page.getByTestId("suggestion")).toHaveText(["Arroz · 2", "Café · 500 g", "Carbón"])
  await product(page).fill("ca")
  await expect(page.getByTestId("suggestion")).toHaveText(["Café · 500 g", "Carbón"])
  await shot(page, "08-suggestions", false)
  await page.getByTestId("suggestion").first().click()
  await expect(line(page, "Café").getByTestId("line-price")).toHaveText("₡5.200")
  await expect(product(page)).toHaveValue("")

  // Written by hand, a known product still brings its price; a repeated one is refused, and what was typed comes back.
  await product(page).fill("carbon")
  await page.keyboard.press("Enter")
  await expect(line(page, "carbon").getByTestId("line-price")).toHaveText("₡3.000")
  await product(page).fill("cafe")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("alert")).toHaveText("«cafe»: Ese producto ya está en la lista.")
  await expect(product(page)).toHaveValue("cafe")
  await expect(page.getByTestId("shop-line")).toHaveCount(2)

  await product(page).fill("Hielo")
  await expect(page.getByRole("alert")).toHaveCount(0)
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill("3")
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill("900")
  await page.getByRole("checkbox", { name: "Guardar también en la lista de siempre" }).check()
  await page.getByRole("button", { name: "Agregar", exact: true }).click()
  await expect(line(page, "Hielo").getByTestId("line-detail")).toHaveText("3 × ₡900")
  expect((await localSql(page, "select name from public.grocery_items order by sort_order")).map((r) => r.name)).toEqual(["Café", "Arroz", "Hielo"])
  await page.getByRole("button", { name: "Agregar", exact: true }).click()
  await expect(page.getByRole("alert")).toHaveText("Escriba el producto.")
  expect(errors).toEqual([])
})

test("finishing: on the food of its split by default, a second list adds to it and the expense shows its lists, a new expense, another expense, or without noting", async ({ page }) => {
  test.setTimeout(120_000)
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  const p15 = await payPeriod(page, 15)
  const comida = (await localSql<{ id: string }>(page, "select id from public.expenses where name = 'Comida' and pay_period_id = $1", [p15]))[0]!.id
  const expense = async (id: string) =>
    (await localSql(page, "select name, amount_crc::int plan, actual_amount_crc::int real, paid_at is not null paid from public.expenses where id = $1", [id]))[0]
  const remaining = async () => (await localSql<{ r: number }>(page, "select remaining::int r from public.month_summary where month_id = $1", [monthId]))[0]!.r
  const start = async (name: string, pay: string | null) => {
    const id = await make(page, name, pay)
    await localCall(page, "setLineChecked", await put(page, id, "Pollo", 7800), true)
    await put(page, id, "Sal")
    await page.goto(`./?local=1#/super/${id}`)
    await expect(h1(page)).toHaveText(name)
    return id
  }

  // 1. Attached: three taps, noted on that split's Comida.
  const first = await start("Semana 1", p15)
  const taps = await countTaps(page)
  await page.getByTestId("finish-list").click()
  await expect(page.getByTestId("finish-missing")).toHaveText("Queda sin comprar: Sal.")
  await paidField(page).click()
  await page.keyboard.type("53850")
  await expect(page.getByTestId("finish-target")).toHaveText([/^Comida · Pago 15 · 15 diciembre/, /^Un gasto nuevo/, /^No anotar/])
  await expect(pick(page, "Comida")).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByTestId("finish-hint")).toHaveText("Comida queda pagado con ₡53.850 como monto real. El plan no cambia.")
  await shot(page, "09-finish")
  await page.getByTestId("finish-submit").click()
  await expect(page.getByTestId("finished-meta")).toHaveText("Terminada hoy 3:41 p. m. por David · anotada en Comida de Diciembre 2026")
  expect(await taps()).toBe(3)
  await shot(page, "10-finished")
  expect(await expense(comida)).toEqual({ name: "Comida", plan: 130000, real: 53850, paid: true })
  expect(await listInDb(page, first)).toMatchObject({ state: "finished", paid: 53850, expense: "Comida" })
  await page.getByTestId("finished-expense").click()
  await expect(h1(page)).toHaveText("Editar gasto")

  // 2. The next week, from the same Comida: what it carries, what it would carry, and over the plan or not.
  const second = await start("Semana 2", p15)
  await page.getByTestId("finish-list").click()
  await paidField(page).fill("40000")
  await expect(pick(page, "Comida")).toContainText("plan ₡130.000 · ya anotado ₡53.850 · con esta compra ₡93.850")
  await expect(page.getByTestId("finish-over")).toHaveCount(0)
  await paidField(page).fill("80000")
  await expect(pick(page, "Comida")).toContainText("ya anotado ₡53.850 · con esta compra ₡133.850")
  await expect(page.getByTestId("finish-over")).toHaveText("Con esta compra, Comida se pasa del plan por ₡3.850. Se puede anotar igual.")
  await expect(page.getByTestId("finish-hint")).toHaveText("Se suma a lo que Comida ya tiene anotado. El plan no cambia.")
  await shot(page, "22-finish-second-list")
  await page.getByTestId("finish-submit").click()
  await expect(page.getByTestId("finished-paid")).toHaveText("₡80.000")
  expect(await expense(comida)).toMatchObject({ plan: 130000, real: 133850 })
  const history = await localSql(page, "select action, changed_by_name who, fields from public.change_history where row_id = $1 order by id desc limit 1", [comida])
  expect(history).toEqual([{ action: "updated", who: "David", fields: [{ field: "actual_amount_crc", before: 53850, after: 133850 }] }])

  // The month shows both lists under the split, and the expense which lists make its amount.
  await page.goto(`./?local=1#/mes/${monthId}`)
  await expect(page.getByTestId("split-15").getByTestId("split-list")).toHaveText([/Semana 2.*anotada en Comida.*₡80\.000/, /Semana 1.*anotada en Comida.*₡53\.850/])
  await shot(page, "23-month-lists-behind-comida")
  await page.goto(`./?local=1#/mes/${monthId}/gasto/${comida}`)
  const behind = page.getByTestId("expense-lists")
  await expect(behind.getByTestId("expense-list")).toHaveText([/^Semana 1.*₡53\.850/, /^Semana 2.*₡80\.000/])
  await expect(behind.getByTestId("expense-real")).toHaveText("Monto real₡133.850")
  await expect(behind.getByTestId("expense-by-hand")).toHaveCount(0)
  // Typed by hand over it: respected, and shown as the difference.
  await localCall(page, "setExpenseActualAmount", comida, 135000)
  await expect(behind.getByTestId("expense-by-hand")).toHaveText("Puesto a mano₡1.150")
  await shot(page, "24-expense-with-its-lists")
  await localCall(page, "setExpenseActualAmount", comida, 133850)
  // "Deshacer" on the second note: the first total is back and that list says so.
  const [note] = await localSql<{ id: number }>(page, "select expense_change_id::int id from public.grocery_trips where id = $1", [second])
  await localCall(page, "undoChange", note!.id)
  await expect(behind.getByTestId("expense-list")).toHaveText([/^Semana 1/])
  await expect(behind.getByTestId("expense-real")).toHaveText("Monto real₡53.850")
  await page.goto(`./?local=1#/super/${second}`)
  await expect(page.getByTestId("finished-meta")).toHaveText("Terminada hoy 3:41 p. m. por David · su anotación en el presupuesto se deshizo")

  // 3. A new expense in that split, named after the list unless changed.
  const before = await remaining()
  await start("Cumpleaños", p15)
  await page.getByTestId("finish-list").click()
  await paidField(page).fill("12500")
  await pick(page, "Un gasto nuevo").click()
  await expect(page.getByRole("textbox", { name: "Nombre del gasto" })).toHaveValue("Cumpleaños")
  await page.getByRole("textbox", { name: "Nombre del gasto" }).fill("Fiesta de Sofi")
  await expect(page.getByTestId("finish-submit")).toHaveText("Terminar y anotar un gasto nuevo")
  await shot(page, "11-finish-new-expense")
  await page.getByTestId("finish-submit").click()
  await expect(page.getByTestId("finished-meta")).toContainText("anotada en Fiesta de Sofi de Diciembre 2026")
  const [party] = await localSql<{ id: string }>(page, "select id from public.expenses where name = 'Fiesta de Sofi' and pay_period_id = $1", [p15])
  expect(await expense(party!.id)).toEqual({ name: "Fiesta de Sofi", plan: 12500, real: 12500, paid: true })
  expect(await remaining()).toBe(before - 12500)

  // Paid by hand already (Feria): offered to a list of its split, and added to.
  await localSql(page, "update public.expenses set paid_at = now(), actual_amount_crc = 20000 where name = 'Feria' and pay_period_id = $1", [p15])
  await start("La feria", p15)
  await page.getByTestId("finish-list").click()
  await paidField(page).fill("3000")
  await page.getByTestId("finish-show-all").click()
  await expect(pick(page, "Feria · Pago 15")).toContainText("plan ₡25.000 · ya anotado ₡20.000 · con esta compra ₡23.000")
  await pick(page, "Feria · Pago 15").click()
  await page.getByTestId("finish-submit").click()
  await expect(page.getByTestId("finished-meta")).toContainText("anotada en Feria")

  // 4. Not attached: "No anotar" is chosen; any expense not paid yet can be.
  await start("Suelta", null)
  await page.getByTestId("finish-list").click()
  await paidField(page).fill("41000")
  await expect(pick(page, "No anotar")).toHaveAttribute("aria-pressed", "true")
  await expect(pick(page, "Un gasto nuevo")).toHaveCount(0)
  await page.getByTestId("finish-show-all").click()
  await pick(page, "Carne · Pago 15").click()
  await page.getByTestId("finish-submit").click()
  await expect(page.getByTestId("finished-meta")).toContainText("anotada en Carne de Diciembre 2026")

  // 5. Without an amount there is nothing to decide.
  const quiet = await start("Sin anotar", p15)
  const changes = await localSql(page, "select max(id)::int n from public.changes")
  await page.getByTestId("finish-list").click()
  await expect(page.getByTestId("finish-targets")).toHaveCount(0)
  await page.getByTestId("finish-submit").click()
  await expect(page.getByTestId("finished-paid")).toHaveText("Sin anotar")
  expect(await localSql(page, "select max(id)::int n from public.changes")).toEqual(changes)
  expect(await listInDb(page, quiet)).toMatchObject({ state: "finished", paid: null, expense: null })

  // The month: the expenses with what was paid, and the finished lists under their split.
  await page.goto(`./?local=1#/mes/${monthId}`)
  const rows = page.getByTestId("split-15").getByTestId("split-list")
  await expect(rows).toHaveCount(5)
  await expect(rows.filter({ hasText: "Semana 1" })).toContainText("Terminada · anotada en Comida₡53.850pagado")
  await expect(rows.filter({ hasText: "Semana 2" })).toContainText("Terminada · sin anotar")
  await expect(rows.filter({ hasText: "Terminada · sin anotar" })).toHaveCount(2)
  expect(errors).toEqual([])
})

test("finishing with a closed month: it says why, and finishes without noting; closed while finishing, nothing is written and the list stays open", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  const p30 = await payPeriod(page, 30)
  const id = await make(page, "La quincena", p30)
  await put(page, id, "Pollo", 7800)
  await page.goto(`./?local=1#/super/${id}/terminar`)
  await paidField(page).fill("7500")
  await expect(page.getByTestId("finish-submit")).toHaveText("Terminar y anotar en Comida")
  await expect(page.getByTestId("finish-submit")).toBeEnabled()
  // Closed from elsewhere, not heard of here yet: refused with the reason.
  await localSql(page, "update public.months set closed_at = now() where id = $1", [monthId])
  await page.getByTestId("finish-submit").click()
  await expect(page.getByRole("alert")).toHaveText("Este mes está cerrado. Reábralo para hacer cambios.")
  expect(await listInDb(page, id)).toMatchObject({ state: "open", paid: null })
  expect(await localSql(page, "select 1 from public.expenses where paid_at is not null")).toEqual([])

  await localPersist(page)
  await page.reload()
  await paidField(page).fill("7500")
  await expect(page.getByTestId("finish-closed")).toHaveText("Diciembre 2026 ya está cerrado: no se puede anotar en ese pago. Puede terminar sin anotar.")
  await expect(page.getByTestId("finish-target")).toHaveText([/^No anotar/])
  await shot(page, "12-finish-closed-month", false)
  await page.getByTestId("finish-submit").click()
  await expect(page.getByTestId("finished-paid")).toHaveText("₡7.500")
  await expect(page.getByTestId("finished-meta")).toContainText("no se anotó en el presupuesto")
  // Readable on the closed month too.
  await page.goto(`./?local=1#/mes/${monthId}`)
  await expect(page.getByTestId("split-30").getByTestId("split-list")).toContainText("Terminada · sin anotar")
  expect(errors).toEqual([])
})

test("a finished list is read only and can be copied, from itself or from Nueva lista", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  const old = await make(page, "Semana 1", await payPeriod(page, 30))
  await localCall(page, "setLineChecked", await put(page, old, "Pollo", 7800), true)
  await put(page, old, "Sal")
  await localCall(page, "finishShoppingList", old, { ...NOTHING, paidCrc: 8000 })
  await page.getByTestId("tab-super").click()
  // "What did we buy last time": two taps from the month.
  await expect(page.getByTestId("lists-empty")).toContainText("No hay listas abiertas")
  await expect(page.getByTestId("last-finished")).toContainText("Semana 1")
  await expect(page.getByTestId("last-finished")).toContainText("₡8.000pagado")
  await shot(page, "13-no-open-lists", false)
  await page.getByTestId("last-finished").click()
  await expect(page.getByTestId("bought").getByTestId("past-line")).toHaveText([/^Pollo/])
  await expect(page.getByTestId("line-toggle")).toHaveCount(0)
  await expect(page.getByTestId("add-product")).toHaveCount(0)
  await expect(page.getByTestId("finish-list")).toHaveCount(0)

  await page.getByTestId("copy-list").click()
  await expect(page.getByTestId("list-progress")).toHaveText("0 de 2 en el carrito")
  await expect(h1(page)).toHaveText("Compra del 30 nov")
  await expect(page.getByTestId("shop-line")).toHaveCount(2)
  await expect(page.getByTestId("list-pay")).toHaveText("Sin asignar a un pago")

  await page.getByTestId("tab-super").click()
  await page.getByTestId("new-list").click()
  await page.getByRole("textbox", { name: "Nombre (opcional)" }).fill("Semana 2")
  await page.getByTestId("pay-choice").filter({ hasText: "Pago 15" }).click()
  await page.getByTestId("start-copy").click()
  await expect(page.getByTestId("copy-choice")).toHaveText([/^Compra del 30 nov.*Abierta/, /^Semana 1.*Terminada/])
  await shot(page, "14-copy-another", false)
  await page.getByTestId("copy-choice").nth(1).click()
  await expect(h1(page)).toHaveText("Semana 2")
  await expect(page.getByTestId("list-pay")).toHaveText("Pago 15 · 15 diciembre")
  await expect(page.getByTestId("shop-line")).toHaveCount(2)
  expect(await listInDb(page, old)).toMatchObject({ state: "finished", n: 2, c: 1, paid: 8000 })
  expect(errors).toEqual([])
})

test("rename, delete (asked in the page) and restore: the list comes back as it was", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  const id = await make(page, "Compra", await payPeriod(page, 30))
  await localCall(page, "setLineChecked", await put(page, id, "Pollo", 7800), true)
  await put(page, id, "Sal")
  await page.getByTestId("tab-super").click()
  await page.getByTestId("open-list").click()
  await page.getByTestId("edit-list").click()
  const name = page.getByRole("textbox", { name: "Nombre" })
  await expect(name).toHaveValue("Compra")
  await name.fill("  ")
  await page.getByRole("button", { name: "Guardar" }).click()
  await expect(page.getByText("Escriba un nombre.")).toBeVisible()
  await name.fill("Feria del sábado")
  await page.getByRole("button", { name: "Guardar" }).click()
  await expect(h1(page)).toHaveText("Feria del sábado")

  await page.getByTestId("edit-list").click()
  await page.getByRole("button", { name: "Eliminar lista" }).click()
  const confirm = page.getByTestId("confirm-delete-list")
  await expect(confirm).toContainText("¿Eliminar «Feria del sábado»?")
  await confirm.getByRole("button", { name: "No, volver" }).click()
  await expect(confirm).toHaveCount(0)
  expect((await listInDb(page, id)).state).toBe("open")
  await page.getByRole("button", { name: "Eliminar lista" }).click()
  await shot(page, "15-delete-list", false)
  await confirm.getByRole("button", { name: "Sí, eliminar" }).click()
  await expect(page.getByTestId("lists-empty")).toBeVisible()
  await expect(page.getByTestId("deleted-lists-link")).toContainText("Eliminadas (1)")
  expect((await listInDb(page, id)).state).toBe("deleted")
  expect(await localSql(page, "select 1 from public.month_grocery_lists($1)", [monthId])).toEqual([])

  await page.getByTestId("deleted-lists-link").click()
  await expect(page.getByTestId("list-row")).toContainText("Eliminada hoy 3:41 p. m. · David")
  await page.getByTestId("list-row").click()
  await expect(page.getByTestId("list-deleted")).toContainText("Al restaurarla vuelve como estaba.")
  await expect(page.getByTestId("line-toggle")).toHaveCount(0)
  await shot(page, "16-deleted-list", false)
  await page.getByTestId("restore-list").click()
  await expect(page.getByTestId("list-progress")).toHaveText("1 de 2 en el carrito")
  await expect(page.getByTestId("list-pay")).toHaveText("Pago 30 · 30 noviembre")
  expect(await listInDb(page, id)).toMatchObject({ name: "Feria del sábado", state: "open", n: 2, c: 1 })
  expect(errors).toEqual([])
})

test("data migration: the trip that was open and the finished ones are lists with a name, with everything in them; the previous app's calls still work", async ({ page }) => {
  const errors = collectErrors(page)
  // The database as it is before this migration, used the way the previous app does.
  await page.goto("./?local=1&antes=20261222000100")
  await page.getByTestId("sign-in-David").click()
  await expect(page.getByTestId("current-user")).toHaveText("David")
  expect(await localSql(page, "select 1 from information_schema.columns where table_name = 'grocery_trips' and column_name = 'name'")).toEqual([])
  const asDavid = (sql: string) =>
    localSql(page, `with me as materialized (select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000da71', true)) ${sql}`)
  await localSql(page, "insert into public.grocery_items (name, quantity, unit_price_crc, sort_order) values ('Arroz', '2', 1600, 1), ('Leche', '6', 900, 2), ('Sal', null, null, 3)")
  const trip = async () => (await asDavid("select public.grocery_current_trip() id from me") as ReadonlyArray<{ id: string }>)[0]!.id
  // A trip finished the week before, and the one that opened by itself after it.
  await setClock(page, "10:15", "2026-11-23")
  const old = await trip()
  await asDavid(`update public.grocery_trip_items set checked_at = now() from me where trip_id = '${old}' and name <> 'Sal'`)
  await asDavid(`select public.grocery_finish_trip('${old}', 8900, null) from me`)
  await setClock(page, "15:41")
  const open = await trip()
  await asDavid(`update public.grocery_trip_items set checked_at = now() from me where trip_id = '${open}' and name = 'Leche'`)
  await localCall(page, "addNote", { kind: "trip", tripId: open }, { body: "Pasar por la farmacia", color: "yellow" })
  await localPersist(page)

  // The new app opens the same database: the migration runs on open.
  await page.goto("./?local=1#/super")
  await page.reload()
  await expect(page.getByTestId("open-list").getByTestId("list-name")).toHaveText("Compra del 30 nov")
  await expect(page.getByTestId("open-list").getByTestId("list-progress")).toHaveText("1 de 3 en el carrito · 1 producto sin precio")
  await expect(page.getByTestId("open-list").getByTestId("list-pay")).toHaveText("Sin asignar")
  await expect(page.getByTestId("last-finished")).toContainText("Compra del 23 nov")
  await expect(page.getByTestId("last-finished")).toContainText("₡8.900pagado")
  await shot(page, "17-after-the-migration", false)
  await page.getByTestId("open-list").click()
  await expect(line(page, "Leche").getByTestId("line-toggle")).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByTestId("note-body")).toHaveText("Pasar por la farmacia")
  expect(await localSql(page, "select 1 from public.changes where table_name like 'grocery%'")).toEqual([])

  // The previous app, still open on the other phone: its calls find the same trip, add to it, finish it.
  expect(await trip()).toBe(open)
  await localSql(page, "select public.grocery_add_to_trip('Pan', '2', null, false, null, 1500)")
  await localSql(page, "select public.grocery_finish_trip($1, 5000, null)", [open])
  expect(await localSql(page, "select paid_crc::int paid, item_count::int n from public.grocery_trip_history where trip_id = $1", [open])).toEqual([{ paid: 5000, n: 4 }])
  expect(errors).toEqual([])
})

test("the assistant: reports the open lists without making one, creates a list in a split, adds to it, moves it", async ({ page }) => {
  const errors = collectErrors(page)
  const assistant = await fakeAssistant(page)
  const monthId = await createDecember(page)
  await seedUsual(page, [["Arroz", "2", 1600], ["Sal", null, null]])
  await page.getByTestId("tab-assistant").click()
  const ask = async (text: string) => {
    await page.getByTestId("chat-input").fill(text)
    await page.getByTestId("chat-send").click()
  }
  const proposal = page.getByTestId("chat-proposal")
  assistant.script.push(
    (request) => {
      const tools = request.tools.map((t) => t.name)
      expect(tools).toEqual(expect.arrayContaining(["get_shopping_lists", "get_shopping_list", "create_shopping_list", "update_shopping_list", "add_grocery_product"]))
      expect(JSON.stringify([request.system, tools])).not.toMatch(/shopping trip|trip_id|this_trip/i)
      return [use("a", "get_shopping_lists", {})]
    },
    (request) => {
      expect(JSON.parse(resultsOf(request).a!)).toMatchObject({ open_lists: [], last_finished: null, usual_list: { total_estimated_crc: 3200, products_without_price: 1 } })
      return [say("No hay listas abiertas.")]
    }
  )
  await ask("¿Hay alguna lista del súper pendiente?")
  await expect(page.getByTestId("chat-assistant").last()).toHaveText("No hay listas abiertas.")
  expect(await localSql(page, "select 1 from public.grocery_trips")).toEqual([])

  assistant.script.push(() => [use("b", "create_shopping_list", { name: "La quincena", start_from: "usual_list", month_id: monthId, slot: 15 })])
  await ask("Hágame la lista de la quincena con lo de siempre, para la del 15")
  await expect(proposal).toContainText("Crear la lista del súper «La quincena» con la lista de siempre, para la quincena del 15 de Diciembre 2026.")
  expect(await localSql(page, "select 1 from public.grocery_trips")).toEqual([])
  await shot(page, "18-assistant-list", false)
  let id = ""
  assistant.script.push((request) => {
    id = (JSON.parse(resultsOf(request).b!) as { list_id: string }).list_id
    return [
      use("c", "add_grocery_product", { where: "list", list_id: id, name: "Queque", quantity: null, unit_price_crc: 9000, note: null }),
      use("d", "update_shopping_list", { list_id: id, name: "Quincena y queque", month_id: monthId, slot: 30 })
    ]
  })
  await page.getByTestId("chat-approve").click()
  await expect(proposal).toContainText("Agregar «Queque» a ₡9.000 la unidad a la lista «La quincena».")
  await expect(proposal).toContainText("Cambiar la lista «La quincena»: nombre «Quincena y queque»; asignarla a la quincena del 30 de Diciembre 2026.")
  assistant.script.push(() => [use("e", "get_shopping_list", { list_id: id })], (request) => {
    expect(JSON.parse(resultsOf(request).e!)).toMatchObject({ name: "Quincena y queque", total_estimated_crc: 12200, products_without_price: 1, pay_block: { slot: 30, month: "Diciembre 2026" } })
    return [say("Listo.")]
  })
  await page.getByTestId("chat-approve").click()
  await expect(page.getByTestId("chat-assistant").last()).toHaveText("Listo.")
  expect(await listInDb(page, id)).toMatchObject({ name: "Quincena y queque", state: "open", n: 3, total: 12200, slot: 30 })
  await page.getByTestId("tab-super").click()
  await expect(card(page, "Quincena y queque").getByTestId("list-pay")).toHaveText("Pago 30 · 30 noviembre")
  expect(assistant.failures).toEqual([])
  expect(errors).toEqual([])
})

test("on a wide screen Súper keeps the app's column, and the total still sticks", async ({ page }) => {
  await signInAs(page, "David")
  await seedUsual(page, USUAL)
  await page.setViewportSize({ width: 1280, height: 720 })
  await newList(page, { from: "usual", name: "La quincena" })
  await page.evaluate(() => window.scrollTo(0, 300))
  await expect.poll(async () => Math.round((await page.getByTestId("list-bar").boundingBox())!.y)).toBe(0)
  const [bar, main] = [(await page.getByTestId("list-bar").boundingBox())!, (await page.getByRole("main").boundingBox())!]
  expect([bar.x, bar.width]).toEqual([main.x, main.width])
  await shot(page, "19-wide", false)
})
