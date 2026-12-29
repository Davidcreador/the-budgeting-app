// Phase 8 e2e: notes as individual paper notes, on the Mes screen and on Súper. Production
// build, LocalBackend (the real migrations on PGlite), a fresh database per test; the screen
// AND the database are checked. Screenshots: docs/evidence/phase-8/.
import AxeBuilder from "@axe-core/playwright"
import type { Locator, Page } from "@playwright/test"
import {
  collectErrors,
  createDecember,
  expect,
  localCall,
  localCallAs,
  localSql,
  setClock,
  shotIn,
  signInAs,
  test
} from "./fixtures.ts"
import { newList, seedUsual } from "./lists.ts"

const shot = shotIn("phase-8")

const board = (page: Page) => page.getByTestId("notes-board")
const card = (page: Page, text: string) => page.getByTestId("note-card").filter({ hasText: text })
const text = (page: Page) => page.getByRole("textbox", { name: "Texto de la nota" })
const h1 = (page: Page) => page.getByRole("heading", { level: 1 })
/** "+ Nueva nota" in the board's header row (only when the board has notes). */
const headerNew = (page: Page) => board(page).locator(".notes-board__head").getByTestId("note-new")
/** The texts of the notes on the board, in the order the screen shows them. */
const boardOrder = (page: Page) => board(page).getByTestId("note-body").allTextContents()

/** axe-core on the page once its short note animations are over (a fading stamp is not a contrast problem). */
const axe = async (page: Page) => {
  await page.waitForFunction(() => document.getAnimations().length === 0)
  return axeNow(page)
}
const axeNow = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations.map((v) =>
    `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`
  )

/** How many lines of text an element takes. */
const lines = (el: Locator) =>
  el.evaluate((e) => {
    const s = getComputedStyle(e)
    const content = e.getBoundingClientRect().height - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom)
    return Math.round(content / parseFloat(s.lineHeight))
  })

/** "Ver cambios (n)" on the note editor: closed at first; opens the note's own history. */
const openChanges = async (page: Page, count: number) => {
  const toggle = page.getByTestId("note-changes-toggle")
  await expect(toggle).toHaveText(`Ver cambios (${count})`)
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByTestId("note-changes").getByTestId("change")).toHaveCount(0)
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  await expect(toggle).toHaveText("Ocultar cambios")
  await expect(page.getByTestId("note-changes").getByTestId("change")).toHaveCount(count)
}

/** "+ Nueva nota" on the board, write, optionally pick a colour, "Guardar": back on the board. */
const addNote = async (page: Page, body: string, color?: string) => {
  const blank = board(page).getByTestId("note-new").or(board(page).getByTestId("notes-empty"))
  const back = await h1(page).textContent()
  await blank.click()
  await expect(h1(page)).toHaveText("Nueva nota")
  await text(page).fill(body)
  if (color !== undefined) await page.getByRole("button", { name: color, exact: true }).click()
  await page.getByTestId("note-save").click()
  await expect(h1(page)).toHaveText(back ?? "")
  await expect(card(page, body.slice(0, 30))).toBeVisible()
}

const notesInDb = (page: Page) =>
  localSql<{ body: string; color: string; author: string; done: boolean; deleted: boolean; month_id: string | null; trip_id: string | null }>(
    page,
    `select n.body, n.color, p.name as author, n.done_at is not null as done, n.deleted_at is not null as deleted,
            n.month_id, n.grocery_trip_id as trip_id
     from public.notes n left join public.profiles p on p.id = n.created_by order by n.sort_order`
  )

/**
 * Puts the board at the same place on screen on every run: waits for what loads around it (the
 * extras above, the comparison below), then scrolls its title to 80 px from the top.
 */
const showBoard = async (page: Page) => {
  await expect(board(page)).toBeVisible()
  await expect(page.getByTestId("compare-card-detail").or(page.getByTestId("list-bar")).first()).not.toHaveText("Cargando…")
  await expect(page.getByText("Cargando extras…")).toHaveCount(0)
  await board(page).evaluate((el) => window.scrollTo(0, Math.round(el.getBoundingClientRect().top + window.scrollY - 80)))
  await page.waitForTimeout(500) // let the scroll and the last refresh settle
}

const switchTo = async (page: Page, who: "David" | "Pau") => {
  await page.getByRole("button", { name: `Cambiar a ${who}` }).click()
  await expect(page.getByTestId("current-user")).toHaveText(who)
}

test("Mes: an empty board invites the first note; David and Pau add notes in their own colours; each one is a paper note with who and when", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  // The old text box is gone.
  await expect(page.getByRole("textbox", { name: "Notas del mes" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Guardar nota" })).toHaveCount(0)
  const empty = board(page).getByTestId("notes-empty")
  await expect(empty).toContainText("Nueva nota")
  await expect(empty).toContainText("Todavía no hay notas este mes.")
  await expect(board(page).getByTestId("note-card")).toHaveCount(0)
  // The empty state is the only "Nueva nota": one short line, no button in the header.
  await expect(headerNew(page)).toHaveCount(0)
  await expect(board(page).getByRole("link", { name: /Nueva nota/ })).toHaveCount(1)
  expect((await empty.boundingBox())!.height).toBeLessThanOrEqual(88)
  // No board panel: the notes sit on the page ground like every other section.
  expect(await board(page).evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)")
  await showBoard(page)
  await shot(page, "01-month-empty-board", false)

  // David: the editor is a note, yellow (his colour) until he picks another.
  await empty.click()
  await expect(h1(page)).toHaveText("Nueva nota")
  await expect(page.getByTestId("note-paper")).toHaveAttribute("data-color", "yellow")
  await expect(page.getByRole("button", { name: "Amarillo", exact: true })).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByRole("group", { name: "Color" }).getByRole("button")).toHaveCount(5)
  // Nothing written: not saved, said next to the note.
  await page.getByTestId("note-save").click()
  await expect(page.getByText("Escriba algo en la nota.")).toBeVisible()
  await text(page).fill("Aguinaldo llega el 20: separar ₡100.000 para el marchamo.")
  await expect(page.getByTestId("note-count")).toHaveText("57/500")
  await shot(page, "02-editor-new-note", false)
  await page.getByTestId("note-save").click()
  await expect(h1(page)).toHaveText("Diciembre 2026")
  const first = card(page, "Aguinaldo llega el 20")
  await expect(first).toHaveAttribute("data-color", "yellow")
  await expect(first.getByTestId("note-author")).toHaveText("Davidhoy 3:41 p. m.")

  await setClock(page, "15:52")
  await addNote(page, "Llamar a la muni por el recibo de la basura", "Verde")

  // Pau: her notes start blue.
  await switchTo(page, "Pau")
  await setClock(page, "16:05")
  await board(page).getByTestId("note-new").click()
  await expect(page.getByTestId("note-paper")).toHaveAttribute("data-color", "blue")
  await expect(page.getByText("Empieza en celeste, el color de sus notas. Se puede cambiar.")).toBeVisible()
  await page.getByRole("link", { name: "Cancelar" }).click()
  await addNote(page, "Comprar los regalos de Navidad: mamá, Sofi y el amigo secreto del trabajo.")
  await setClock(page, "16:12")
  await addNote(page, "¿Cambiamos el plan del cel?", "Rosado")

  // The board: newest first, both authors told apart by name and colour.
  const cards = board(page).getByTestId("note-card")
  await expect(cards).toHaveCount(4)
  expect(await cards.evaluateAll((els) => els.map((e) => [e.getAttribute("data-color"), e.querySelector("[data-testid=note-author] strong")?.textContent]))).toEqual([
    ["pink", "Pau"], ["blue", "Pau"], ["green", "David"], ["yellow", "David"]
  ])
  await expect(card(page, "regalos").getByTestId("note-author")).toHaveText("Pauhoy 4:05 p. m.")
  await expect(board(page).getByTestId("notes-count")).toHaveText("4 pendientes")
  // With notes, "Nueva nota" is a small button in the header row, next to the count.
  await expect(headerNew(page)).toHaveText("Nueva nota")
  await expect(board(page).getByTestId("notes-empty")).toHaveCount(0)
  const head = await board(page).locator(".notes-board__head").boundingBox()
  expect(head!.height).toBeLessThanOrEqual(52)
  // A paper note: its colour, tape, a barely-there tilt, a soft shadow.
  // (Each note keeps its own angle, from its place on the board: the third note leans 0.5°.)
  await expect.poll(() => card(page, "regalos").evaluate((el) => {
    const s = getComputedStyle(el)
    return { bg: s.backgroundColor, rotate: s.rotate, shadow: s.boxShadow !== "none", tape: getComputedStyle(el.querySelector(".note__tape")!).width }
  })).toEqual({ bg: "rgb(222, 232, 241)", rotate: "0.5deg", shadow: true, tape: "52px" })
  const tilts = await board(page).getByTestId("note-card").evaluateAll((els) => els.map((e) => Math.abs(parseFloat(getComputedStyle(e).rotate) || 0)))
  expect(Math.max(...tilts)).toBeLessThanOrEqual(0.6)

  const db = await notesInDb(page)
  expect(db.map((n) => [n.body.slice(0, 20), n.color, n.author, n.month_id])).toEqual([
    ["Aguinaldo llega el 2", "yellow", "David", monthId],
    ["Llamar a la muni por", "green", "David", monthId],
    ["Comprar los regalos ", "blue", "Pau", monthId],
    ["¿Cambiamos el plan d", "pink", "Pau", monthId]
  ])
  // Each one is in the month's history, by its author.
  const history = await localSql<{ action: string; by: string }>(
    page, `select action, changed_by_name as by from public.change_history where table_name = 'notes' order by id`
  )
  expect(history).toEqual([
    { action: "created", by: "David" }, { action: "created", by: "David" }, { action: "created", by: "Pau" }, { action: "created", by: "Pau" }
  ])
  // Nothing goes to the old column any more.
  expect((await localSql(page, "select note from public.months where id = $1", [monthId]))[0]!.note).toBeNull()
  await showBoard(page)
  await shot(page, "03-month-board-two-authors", false)
  expect(errors).toEqual([])
})

test("a note: edit text and colour, Lista from the board, Reabrir in the editor, delete (in-page confirmation), restore, Deshacer", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  await addNote(page, "Pagar el marchamo antes del 31")
  await addNote(page, "Revisar el recibo de la luz")
  const [luz] = await localSql<{ id: string }>(page, "select id from public.notes where body like 'Revisar%'")

  // Open it, change the text and the colour.
  await card(page, "Revisar el recibo").getByTestId("note-open").click()
  await expect(h1(page)).toHaveText("Nota")
  await expect(text(page)).toHaveValue("Revisar el recibo de la luz")
  // Its history is folded: "Ver cambios (1)". Open: the creation, said once, with no Deshacer
  // (deleting the note is how it goes away).
  await openChanges(page, 1)
  const created = page.getByTestId("note-changes").getByTestId("change")
  await expect(created).toHaveText("Agregada · AmarilloDavid · hoy 3:41 p. m.")
  await expect(created.getByRole("button")).toHaveCount(0)
  await text(page).fill("Revisar el recibo de la luz: vino ₡12.000 más alto")
  await page.getByRole("button", { name: "Verde", exact: true }).click()
  await expect(page.getByTestId("note-paper")).toHaveAttribute("data-color", "green")
  await page.getByTestId("note-save").click()
  await expect(h1(page)).toHaveText("Diciembre 2026")
  await expect(card(page, "vino ₡12.000 más alto")).toHaveAttribute("data-color", "green")

  // Lista from the board: the round button; the note goes after the open ones, flat, drained, stamped.
  expect(await boardOrder(page)).toEqual(["Revisar el recibo de la luz: vino ₡12.000 más alto", "Pagar el marchamo antes del 31"])
  const done = card(page, "Revisar el recibo").getByRole("button", { name: /^Lista: Revisar el recibo/ })
  await done.click()
  await expect(done).toHaveAttribute("aria-pressed", "true")
  const resolved = card(page, "Revisar el recibo")
  await expect(resolved).toHaveAttribute("data-done", "true")
  await expect(resolved.getByTestId("note-stamp")).toHaveText("Lista · David")
  await expect(board(page).getByTestId("notes-count")).toHaveText("1 pendiente · 1 lista")
  await expect.poll(() => boardOrder(page)).toEqual(["Pagar el marchamo antes del 31", "Revisar el recibo de la luz: vino ₡12.000 más alto"])
  // Only two "lista" notes or fewer: nothing to fold.
  await expect(board(page).getByTestId("notes-folded-toggle")).toHaveCount(0)
  // It lies flat, keeps its text un-crossed and readable.
  await expect.poll(() => resolved.evaluate((el) => {
    const s = getComputedStyle(el)
    const body = getComputedStyle(el.querySelector("[data-testid=note-body]")!)
    return { rotate: s.rotate, line: body.textDecorationLine, color: body.color }
  })).toEqual({ rotate: "0deg", line: "none", color: "rgb(58, 68, 63)" })
  expect((await localSql<{ done: boolean }>(page, "select done_at is not null as done from public.notes where id = $1", [luz!.id]))[0]!.done).toBe(true)
  await showBoard(page)
  await shot(page, "04-done-note", false)

  // Reabrir in the editor; its history (folded) says who did what, each thing once.
  await resolved.getByTestId("note-open").click()
  await expect(page.getByTestId("note-stamp")).toHaveText("Lista · David")
  await expect(page.getByTestId("note-toggle-done")).toHaveText("Reabrir")
  await openChanges(page, 3)
  const changes = page.getByTestId("note-changes").getByTestId("change")
  await expect(changes.nth(0)).toHaveText(/^Marcada como listaDavid · hoy 3:41 p\. m\.Deshacer$/)
  await expect(changes.nth(0)).not.toContainText("Nota lista")
  await expect(changes.nth(1)).toContainText("Texto: antes Revisar el recibo de la luz → Revisar el recibo de la luz: vino ₡12.000 más alto")
  await expect(changes.nth(1)).toContainText("Color: antes Amarillo → Verde")
  await expect(changes.nth(1)).toContainText("David · hoy 3:41 p. m.")
  await expect(changes.nth(1)).not.toContainText("Nota cambiada")
  // Deshacer on lista and on the text / colour change; none on the creation.
  await expect(changes.nth(0).getByRole("button", { name: /^Deshacer/ })).toHaveCount(1)
  await expect(changes.nth(1).getByRole("button", { name: /^Deshacer/ })).toHaveCount(1)
  await expect(changes.nth(2)).toContainText("Agregada · Amarillo")
  await expect(changes.nth(2).getByRole("button")).toHaveCount(0)
  expect(await axe(page)).toEqual([])
  // The whole editor in one picture: a taller window, so the tab bar does not cover it.
  await page.setViewportSize({ width: 390, height: 1500 })
  await page.evaluate(() => window.scrollTo(0, 0))
  await shot(page, "06-editor-note-changes-open", false)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByTestId("note-toggle-done").click()
  await expect(page.getByTestId("note-toggle-done")).toHaveText("Marcar como lista")
  await expect(page.getByTestId("note-stamp")).toHaveCount(0)

  // Deshacer the colour/text change: both come back.
  await changes.filter({ hasText: "Color:" }).getByRole("button", { name: /^Deshacer/ }).click()
  await expect(page.getByTestId("undo-done")).toHaveText("Deshecho")
  await expect(text(page)).toHaveValue("Revisar el recibo de la luz")
  await expect(page.getByTestId("note-paper")).toHaveAttribute("data-color", "yellow")

  // Delete: asked in the page first ("No, volver" keeps it), then gone from the board.
  await page.getByRole("button", { name: "Eliminar nota" }).click()
  await expect(page.getByTestId("confirm-delete")).toContainText("¿Eliminar esta nota?")
  await page.getByRole("button", { name: "No, volver" }).click()
  await expect(page.getByTestId("confirm-delete")).toHaveCount(0)
  await page.getByRole("button", { name: "Eliminar nota" }).click()
  await page.getByRole("button", { name: "Sí, eliminar" }).click()
  await expect(h1(page)).toHaveText("Diciembre 2026")
  await expect(card(page, "Revisar el recibo")).toHaveCount(0)
  await expect(page.getByTestId("deleted-link")).toContainText("Eliminados (1)")
  await expect(page.getByTestId("deleted-link")).toContainText("Un gasto, extra o nota que se puede restaurar.")
  expect((await localSql<{ deleted: boolean }>(page, "select deleted_at is not null as deleted from public.notes where id = $1", [luz!.id]))[0]!.deleted).toBe(true)

  // Its address says it was deleted and offers Restaurar.
  await page.goto(`./?local=1#/mes/${monthId}/notas/${luz!.id}`)
  await expect(page.getByTestId("note-deleted")).toContainText("Esta nota fue eliminada.")
  // Its history: the delete offers Restaurar too.
  await page.getByTestId("note-changes-toggle").click()
  await expect(changes.nth(0)).toContainText("Eliminada")
  await expect(changes.nth(0).getByRole("button", { name: /^Restaurar/ })).toHaveCount(1)
  await page.getByTestId("note-restore").click()
  await expect(page.getByTestId("note-paper")).toBeVisible()
  await expect(text(page)).toHaveValue("Revisar el recibo de la luz")
  await page.getByRole("link", { name: "Volver" }).click()
  await expect(card(page, "Revisar el recibo")).toBeVisible()
  const actions = await localSql<{ action: string; undo: boolean }>(
    page, "select action, undo_of is not null as undo from public.changes where row_id = $1 order by id", [luz!.id]
  )
  expect(actions.map((a) => `${a.action}${a.undo ? " (deshacer)" : ""}`)).toEqual([
    "created", "updated", "updated", "updated", "updated (deshacer)", "deleted", "restored"
  ])
  expect(errors).toEqual([])
})

test("done notes: open ones first, the lista ones last; past two they fold behind 'Ver listas (n)', which opens them", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  for (const body of ["Uno: pagar el agua", "Dos: llamar a la muni", "Tres: revisar el seguro", "Cuatro: cena del 24", "Cinco: regalos de Navidad"]) {
    await addNote(page, body)
  }
  const ids = Object.fromEntries((await localSql<{ id: string; body: string }>(page, "select id, body from public.notes")).map((r) => [r.body.split(":")[0]!, r.id]))
  // Two done (from the board): they go to the end, the last one done first; still shown.
  for (const which of ["Dos", "Cuatro"]) {
    await card(page, which).getByRole("button", { name: new RegExp(`^Lista: ${which}`) }).click()
    await expect(card(page, which)).toHaveAttribute("data-done", "true")
  }
  await expect.poll(() => boardOrder(page)).toEqual([
    "Cinco: regalos de Navidad", "Tres: revisar el seguro", "Uno: pagar el agua", "Cuatro: cena del 24", "Dos: llamar a la muni"
  ])
  await expect(board(page).getByTestId("notes-folded-toggle")).toHaveCount(0)
  // A third (Pau, on her phone): all three fold behind "Ver listas (3)", closed.
  await setClock(page, "15:50")
  await localCallAs(page, "Pau", "setNoteDone", ids.Uno, true)
  const toggle = board(page).getByTestId("notes-folded-toggle")
  await expect(toggle).toHaveText("Ver listas (3)")
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(board(page).getByTestId("notes-count")).toHaveText("2 pendientes · 3 listas")
  await expect.poll(() => boardOrder(page)).toEqual(["Cinco: regalos de Navidad", "Tres: revisar el seguro"])
  await expect(board(page).locator("[data-done=true]")).toHaveCount(0)
  // The order and the folding are the database's (month_notes), not the screen's.
  const db = await localSql<{ body: string; folded: boolean }>(page, "select body, folded from public.month_notes($1)", [monthId])
  expect(db.map((r) => [r.body.split(":")[0], r.folded])).toEqual([["Cinco", false], ["Tres", false], ["Uno", true], ["Cuatro", true], ["Dos", true]])
  await showBoard(page)
  await shot(page, "05-done-notes-folded", false)
  // Open: the three lista notes, last done first, after the open ones; close again.
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  await expect(toggle).toHaveText("Ocultar listas")
  await expect.poll(() => boardOrder(page)).toEqual([
    "Cinco: regalos de Navidad", "Tres: revisar el seguro", "Uno: pagar el agua", "Cuatro: cena del 24", "Dos: llamar a la muni"
  ])
  const controlled = await toggle.getAttribute("aria-controls")
  await expect(page.locator(`#${controlled}`).getByTestId("note-card")).toHaveCount(3)
  await expect(card(page, "Uno").getByTestId("note-stamp")).toHaveText("Lista · Pau")
  expect(await axe(page)).toEqual([])
  // Reopening one from the open fold: two left, nothing folds any more.
  await card(page, "Dos").getByRole("button", { name: /^Lista: Dos/ }).click()
  await expect(board(page).getByTestId("notes-folded-toggle")).toHaveCount(0)
  await expect.poll(() => boardOrder(page)).toEqual([
    "Cinco: regalos de Navidad", "Tres: revisar el seguro", "Dos: llamar a la muni", "Uno: pagar el agua", "Cuatro: cena del 24"
  ])
  expect(errors).toEqual([])
})

test("a long note is clamped on the board with 'ver más' and opens in full; more than 500 characters is refused", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  const long = "Lista para la reunión con el banco: " +
    "llevar las últimas tres colillas de salario, la constancia de la CCSS, el estado de cuenta de la tarjeta, " +
    "la cédula de los dos, la carta de la empresa con el salario bruto y el neto, las facturas del carro, " +
    "y preguntar por la tasa fija a cinco años, la comisión por pago anticipado y el seguro de desempleo."
  await addNote(page, long)
  await addNote(page, "Corta")
  const big = card(page, "reunión con el banco")
  await expect(big.getByTestId("note-more")).toHaveText("ver más")
  await expect(card(page, "Corta").getByTestId("note-more")).toHaveCount(0)
  // Clamped, not cut sideways: the text box is shorter than its content, and nothing overflows.
  const box = await big.getByTestId("note-body").evaluate((el) => ({ clamped: el.scrollHeight > el.clientHeight + 2, wide: el.scrollWidth > el.clientWidth + 1 }))
  expect(box).toEqual({ clamped: true, wide: false })
  await big.getByTestId("note-more").click()
  await expect(text(page)).toHaveValue(long)
  // Open in full: the text area is as tall as the text (no scrolling inside it).
  expect(await text(page).evaluate((el) => el.scrollHeight <= el.clientHeight + 2)).toBe(true)
  await shot(page, "07-long-note-open", false)

  // 501 characters: the counter turns red and nothing is sent.
  await text(page).fill("x".repeat(501))
  await expect(page.getByTestId("note-count")).toHaveText("501/500")
  await page.getByTestId("note-save").click()
  await expect(page.getByText("Máximo 500 caracteres (tiene 501).")).toBeVisible()
  expect((await localSql<{ n: number }>(page, "select count(*)::int n from public.notes where body like 'xxx%'"))[0]!.n).toBe(0)
  expect(errors).toEqual([])
})

test("closed month: the notes are readable, every note action is gone, the editor is read-only, the database refuses", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  await addNote(page, "Pagar el marchamo antes del 31")
  const [note] = await localSql<{ id: string }>(page, "select id from public.notes")
  await page.waitForTimeout(400) // let the board settle
  // Pau closes it on her phone: the open screen follows (live update).
  await localCallAs(page, "Pau", "closeMonth", monthId)
  await expect(page.getByTestId("closed-notice")).toBeVisible()
  await expect(board(page).getByTestId("notes-locked")).toHaveText("Mes cerrado: las notas se pueden leer, pero no cambiar.")
  await expect(card(page, "marchamo")).toBeVisible()
  await expect(board(page).getByTestId("note-new")).toHaveCount(0)
  await expect(board(page).getByRole("button")).toHaveCount(0)
  // The header row keeps the title and the count; no "Nueva nota".
  await expect(board(page).locator(".notes-board__head")).toHaveText("Notas del mes1 pendiente")
  await showBoard(page)
  await shot(page, "08-closed-month-board", false)

  await card(page, "marchamo").getByTestId("note-open").click()
  await expect(page.getByTestId("closed-notice")).toContainText("Mes cerrado: esta nota se puede leer, pero no cambiar.")
  await expect(page.getByTestId("note-read")).toHaveText("Pagar el marchamo antes del 31")
  await expect(text(page)).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Verde", exact: true })).toHaveCount(0)
  await expect(page.getByTestId("note-save")).toHaveCount(0)
  await expect(page.getByTestId("note-toggle-done")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Eliminar nota" })).toHaveCount(0)
  await expect(page.getByTestId("note-changes").getByRole("button", { name: /^Deshacer/ })).toHaveCount(0)
  await shot(page, "09-closed-month-note", false)
  // A new note by its address: read-only too.
  await page.goto(`./?local=1#/mes/${monthId}/notas/nueva`)
  await expect(text(page)).toHaveCount(0)
  await expect(page.getByTestId("note-save")).toHaveCount(0)
  // And the database says no.
  await expect(localCall(page, "setNoteDone", note!.id, true)).rejects.toThrow(/closed/)
  await expect(localCall(page, "addNote", { kind: "month", monthId }, { body: "x", color: "yellow" })).rejects.toThrow(/closed/)
  expect(errors).toEqual([])
})

test("Súper: each list's own board; a finished list keeps its notes and the next one starts empty; a note on a list finished behind the screen is refused", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  await seedUsual(page, [["Leche", "6 cajas", 5400, "sin lactosa"], ["Arroz", "2 kg", 3200]])
  const list = await newList(page, { from: "usual" })
  // Product notes stay as they were (short blue text under the product).
  await expect(page.getByTestId("shop-line").filter({ hasText: "Leche" }).getByTestId("line-note")).toHaveText("sin lactosa")
  await expect(board(page)).toHaveAttribute("data-scope", "trip")
  await expect(board(page).getByTestId("notes-empty")).toContainText("Todavía no hay notas para esta lista")
  await addNote(page, "Pasar por la farmacia: pastillas de la presión")
  await page.getByTestId("tab-super").click()
  await switchTo(page, "Pau")
  await page.getByTestId("open-list").click()
  await addNote(page, "Hay 2x1 en café los jueves", "Durazno")
  await expect(board(page).getByTestId("note-card")).toHaveCount(2)
  await expect(headerNew(page)).toHaveAttribute("href", `#/super/${list}/notas/nueva`)
  await expect(board(page).getByTestId("notes-count")).toHaveText("2 pendientes")
  await showBoard(page)
  await shot(page, "10-super-board", false)
  const rows = await notesInDb(page)
  expect(rows.map((n) => [n.author, n.color, n.trip_id, n.month_id])).toEqual([
    ["David", "yellow", list, null], ["Pau", "peach", list, null]
  ])
  // A list's notes are not in the month's Historial.
  expect((await localSql(page, "select 1 from public.change_history where table_name = 'notes' and month_id is not null")).length).toBe(0)

  // Here "lista" is the shopping list: a done note is "hecha".
  await card(page, "farmacia").getByRole("button", { name: /^Hecha: Pasar por la farmacia/ }).click()
  await expect(card(page, "farmacia").getByTestId("note-stamp")).toHaveText("Hecha · Pau")
  await expect(board(page).getByTestId("notes-count")).toHaveText("1 pendiente · 1 hecha")

  // Open one, then the list is finished on the other phone and this one has not heard yet: saving is refused.
  await card(page, "2x1 en café").getByTestId("note-open").click()
  await text(page).fill("Hay 2x1 en café los jueves y viernes")
  await localSql(page, "select public.grocery_finish_list($1)", [list])
  await page.getByTestId("note-save").click()
  await expect(page.getByRole("alert")).toHaveText("Esta compra ya se terminó: ya no se puede cambiar.")
  await expect(text(page)).toHaveValue("Hay 2x1 en café los jueves y viernes")

  // The next list starts with an empty board; the finished one keeps its two notes.
  await newList(page, { from: "empty" })
  await expect(board(page).getByTestId("notes-empty")).toContainText("Todavía no hay notas para esta lista.")
  await expect(headerNew(page)).toHaveCount(0)
  const kept = await localSql<{ body: string }>(page, "select body from public.notes where grocery_trip_id = $1 order by sort_order", [list])
  expect(kept.map((k) => k.body)).toEqual(["Pasar por la farmacia: pastillas de la presión", "Hay 2x1 en café los jueves"])
  // The finished list's note, by its address: readable, frozen.
  const [old] = await localSql<{ id: string }>(page, "select id from public.notes where body like 'Pasar%'")
  await page.goto(`./?local=1#/super/notas/${old!.id}`)
  await expect(page.getByTestId("closed-notice")).toHaveText("Compra terminada: sus notas ya no se pueden cambiar.")
  await expect(page.getByTestId("note-read")).toHaveText("Pasar por la farmacia: pastillas de la presión")
  await expect(page.getByTestId("note-save")).toHaveCount(0)
  await page.getByRole("link", { name: "Volver" }).click()
  await expect(page.getByTestId("finished-summary")).toBeVisible()
  expect(errors).toEqual([])
})

test("Historial: note changes read 'Nota agregada', 'Nota cambiada', 'Nota lista', 'Nota eliminada'; a colour-only change is only under 'Notas'; the filters and Deshacer / Restaurar work", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  await addNote(page, "Aguinaldo llega el 20")
  const [id] = await localSql<{ id: string }>(page, "select id from public.notes")
  await setClock(page, "15:45")
  await localCallAs(page, "Pau", "updateNote", id!.id, { body: "Aguinaldo llega el 18, no el 20 como decía la carta de la empresa", color: "blue" })
  await localCall(page, "setNoteDone", id!.id, true)
  await setClock(page, "15:50")
  await addNote(page, "Nota de prueba")
  const [prueba] = await localSql<{ id: string }>(page, "select id from public.notes where body = 'Nota de prueba'")
  // Pau repaints it (colour only), then David deletes it.
  await setClock(page, "15:51")
  await localCallAs(page, "Pau", "updateNote", prueba!.id, { body: "Nota de prueba", color: "pink" })
  await localCall(page, "deleteNote", prueba!.id)
  // Recorded like every change, but the database leaves it out of the overview.
  expect(await localSql(page, "select action, in_overview from public.change_history where row_id = $1 order by id", [prueba!.id])).toEqual([
    { action: "created", in_overview: true }, { action: "updated", in_overview: false }, { action: "deleted", in_overview: true }
  ])

  await page.goto(`./?local=1#/mes/${monthId}/historial`)
  const entries = page.getByTestId("history-entry")
  // "Todo": no "Nota cambiada" for the colour change.
  await expect(page.getByRole("button", { name: "Todo" })).toHaveAttribute("aria-pressed", "true")
  await expect(entries.first()).toBeVisible()
  const metas = await page.getByTestId("entry-meta").allTextContents()
  expect(metas.filter((m) => m.includes("3:51") && m.startsWith("Nota cambiada"))).toEqual([])
  expect(metas.slice(0, 5)).toEqual([
    "Nota eliminada · David · 3:51 p. m.",
    "Nota agregada · David · 3:50 p. m.",
    "Nota lista · David · 3:45 p. m.",
    "Nota cambiada · Pau · 3:45 p. m.",
    "Nota agregada · David · 3:41 p. m."
  ])
  const changed = entries.filter({ hasText: "Nota cambiada" })
  // Named by its text as it is after the change (cut to 40 characters).
  await expect(changed.getByTestId("entry-title")).toHaveText("“Aguinaldo llega el 18, no el 20 como de…”")
  await expect(changed).toContainText("Texto: antes Aguinaldo llega el 20 → Aguinaldo llega el 18, no el 20 como decía la carta de la empresa")
  await expect(changed).toContainText("Color: antes Amarillo → Celeste")
  await expect(changed).toContainText("Nota del mes")
  await page.setViewportSize({ width: 390, height: 1560 })
  await shot(page, "11-historial-notes", false)
  await page.setViewportSize({ width: 390, height: 844 })

  // "Notas": every change of the month's notes, the colour change too; nothing else.
  await page.getByRole("button", { name: "Notas" }).click()
  await expect(page.getByRole("button", { name: "Notas" })).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByTestId("entry-meta")).toHaveText([
    "Nota eliminada · David · 3:51 p. m.",
    "Nota cambiada · Pau · 3:51 p. m.",
    "Nota agregada · David · 3:50 p. m.",
    "Nota lista · David · 3:45 p. m.",
    "Nota cambiada · Pau · 3:45 p. m.",
    "Nota agregada · David · 3:41 p. m."
  ])
  const colour = entries.filter({ hasText: "Nota cambiada · Pau · 3:51 p. m." })
  await expect(colour).toContainText("Color: antes Amarillo → Rosado")
  expect(await axe(page)).toEqual([])
  await page.setViewportSize({ width: 390, height: 1300 })
  await shot(page, "12-historial-notes-filter", false)
  await page.setViewportSize({ width: 390, height: 844 })

  // Filters: Agregados / Eliminados.
  await page.getByRole("button", { name: "Agregados" }).click()
  await expect(entries.filter({ hasText: "Nota agregada" })).toHaveCount(2)
  await page.getByRole("button", { name: "Eliminados" }).click()
  await expect(entries).toHaveCount(1)
  await entries.getByRole("button", { name: /^Restaurar/ }).click()
  await expect(entries.getByTestId("undo-done")).toHaveText("Restaurado")
  expect((await localSql<{ deleted: boolean }>(page, "select deleted_at is not null as deleted from public.notes where id = $1", [prueba!.id]))[0]!.deleted).toBe(false)
  // Deshacer Pau's change from Todo: text and colour come back.
  await page.getByRole("button", { name: "Todo" }).click()
  await changed.getByRole("button", { name: /^Deshacer/ }).click()
  await expect(changed.getByTestId("undo-done")).toHaveText("Deshecho")
  const [back] = await localSql<{ body: string; color: string }>(page, "select body, color from public.notes where id = $1", [id!.id])
  expect(back).toEqual({ body: "Aguinaldo llega el 20", color: "yellow" })
  expect(errors).toEqual([])
})

test("live: a note Pau adds and edits on her phone appears on David's open board without a reload, with a short 'Actualizado' notice", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  await addNote(page, "Aguinaldo llega el 20")
  await page.evaluate(() => ((window as unknown as { __marker: number }).__marker = 42))
  await setClock(page, "16:05")
  const id = await localCallAs(page, "Pau", "addNote", { kind: "month", monthId }, { body: "Hoy cenamos donde mi mamá", color: "blue" }) as string
  const arrived = card(page, "cenamos donde mi mamá")
  await expect(arrived).toBeVisible()
  await expect(arrived.getByTestId("note-author")).toHaveText("Pauhoy 4:05 p. m.")
  const notice = page.getByTestId("update-notice")
  const said = notice.locator(".update-notice__text")
  const excerpt = notice.getByTestId("update-notice-excerpt")
  // Who and what kind of change, then the note's first words; "Ver" opens it.
  await expect(said).toHaveText("Actualizado: Pau agregó la nota")
  await expect(excerpt).toHaveText("“Hoy cenamos donde mi mamá”")
  await showBoard(page)
  await shot(page, "13-live-note-on-the-board", false)

  // An edit to a long text: no old → new in the notice, only the first 40 characters.
  await localCallAs(page, "Pau", "updateNote", id, { body: "Hoy cenamos donde mi mamá a las 7: llevar el queque y los platos que nos prestó", color: "blue" })
  await expect(card(page, "a las 7")).toBeVisible()
  await expect(said).toHaveText("Actualizado: Pau cambió la nota")
  await expect(excerpt).toHaveText("“Hoy cenamos donde mi mamá a las 7: llev…”")
  await expect(notice).not.toContainText("→")
  await page.evaluate(() => window.scrollTo(0, 0))
  await shot(page, "14-live-note-notice", false)
  // Two lines on the narrowest phone, whatever the kind of change: one for who / what, one for
  // the excerpt, shown whole.
  await page.setViewportSize({ width: 360, height: 800 })
  const twoLines = async () => {
    expect(await lines(said)).toBe(1)
    expect(await lines(excerpt)).toBe(1)
    expect(await excerpt.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
  }
  await twoLines()
  await localCallAs(page, "Pau", "updateNote", id, { body: "Hoy cenamos donde mi mamá a las 7: llevar el queque y los platos que nos prestó", color: "pink" })
  await expect(said).toHaveText("Actualizado: Pau cambió el color de")
  await twoLines()
  await localCallAs(page, "Pau", "setNoteDone", id, true)
  await expect(said).toHaveText("Actualizado: Pau marcó como lista")
  await twoLines()
  await localCallAs(page, "Pau", "undoChange", (await localSql<{ id: number }>(page, "select max(id)::int as id from public.changes"))[0]!.id)
  await expect(said).toHaveText("Actualizado: Pau deshizo un cambio en")
  await twoLines()
  await page.setViewportSize({ width: 390, height: 844 })
  // "Ver" opens that note.
  await notice.getByTestId("update-notice-link").click()
  await expect(text(page)).toHaveValue("Hoy cenamos donde mi mamá a las 7: llevar el queque y los platos que nos prestó")
  expect(await page.evaluate(() => (window as unknown as { __marker?: number }).__marker)).toBe(42)
  expect(errors).toEqual([])
})

test("data migration: the old 'Notas del mes' and 'Notas de esta compra' text become notes, with their author, and the boards show them", async ({ page }) => {
  const errors = collectErrors(page)
  // The app and database as they were before the notes migration.
  await page.goto("./?local=1&antes=20261208000100")
  await page.getByTestId("sign-in-David").click()
  await expect(page.getByTestId("current-user")).toHaveText("David")
  expect((await localSql(page, "select to_regclass('public.notes') is null as missing"))[0]!.missing).toBe(true)
  const monthId = await localCall(page, "createMonthFromBase", {
    label: "Diciembre 2026", periodStart: "2026-12-01", salaryUsd: 3975, exchangeRate: 436, rateDate: "2026-11-30",
    payDate30: "2026-11-30", payDate15: "2026-12-15", excludeBaseIds: []
  }) as string
  // As that version of the app did on opening Súper.
  const tripId = (await localSql<{ id: string }>(page, `insert into public.grocery_trips (created_by)
    values ('00000000-0000-4000-8000-00000000da71') returning id`))[0]!.id
  // Written the old way (one text box each), by Pau, as the old app did (audited for the month).
  const PAU = "00000000-0000-4000-8000-0000000000a0"
  await localSql(page, `with me as (select set_config('request.jwt.claim.sub', $1, true))
    update public.months set note = $2 from me where id = $3`, [PAU, "Aguinaldo llega el 20.\nNo olvidar el marchamo.", monthId])
  await localSql(page, `update public.grocery_trips set note = 'Pasar por la farmacia' where id = $1`, [tripId])
  await page.waitForTimeout(800) // PGlite relaxed durability: let IndexedDB catch up before the reload

  // The new app opens the same database: the migration runs on open.
  await page.goto("./?local=1")
  await expect(page.getByTestId("current-user")).toHaveText("David")
  await page.goto(`./?local=1#/mes/${monthId}`)
  await expect(h1(page)).toHaveText("Diciembre 2026")
  const migrated = card(page, "Aguinaldo llega el 20.")
  await expect(migrated.getByTestId("note-body")).toHaveText("Aguinaldo llega el 20.\nNo olvidar el marchamo.")
  await expect(migrated.getByTestId("note-author")).toContainText("Pau")
  await expect(migrated).toHaveAttribute("data-color", "blue")
  await showBoard(page)
  await shot(page, "15-migrated-month-note", false)
  const rows = await localSql<{ body: string; by: string; imported_from: string; month_id: string | null; trip_id: string | null }>(page,
    `select n.body, p.name as by, n.imported_from, n.month_id, n.grocery_trip_id as trip_id
     from public.notes n join public.profiles p on p.id = n.created_by order by n.imported_from desc`)
  expect(rows).toEqual([
    { body: "Aguinaldo llega el 20.\nNo olvidar el marchamo.", by: "Pau", imported_from: "months.note", month_id: monthId, trip_id: null },
    { body: "Pasar por la farmacia", by: "David", imported_from: "grocery_trips.note", month_id: null, trip_id: tripId }
  ])
  // No "Nota agregada" by nobody in the Historial.
  expect((await localSql(page, "select 1 from public.changes where table_name = 'notes'")).length).toBe(0)
  // Its editor says where it came from.
  await migrated.getByTestId("note-open").click()
  await expect(page.getByTestId("note-no-changes")).toContainText("Viene de las notas de antes")
  await page.getByTestId("tab-super").click()
  await page.getByTestId("open-list").click()
  await expect(card(page, "Pasar por la farmacia").getByTestId("note-author")).toContainText("David")
  expect(errors).toEqual([])
})

test("reduced motion: notes lie flat and nothing animates (a new note, a note marked lista)", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await createDecember(page)
  await addNote(page, "Uno")
  await addNote(page, "Dos")
  await card(page, "Uno").getByRole("button", { name: /^Lista: Uno/ }).click()
  await expect(card(page, "Uno")).toHaveAttribute("data-done", "true")
  const motion = await page.evaluate(() =>
    Array.from(document.querySelectorAll(".note, .note__stamp, .note__tape")).map((el) => {
      const s = getComputedStyle(el)
      return `${s.rotate}|${s.animationName}|${s.transitionDuration}`
    })
  )
  expect(motion.length).toBeGreaterThan(4)
  for (const m of motion) expect(m).toMatch(/^none\|none\|0s$/)
  // Without the preference, the same board tilts (there is no note animation either way).
  await page.emulateMedia({ reducedMotion: "no-preference" })
  const tilted = await card(page, "Dos").evaluate((el) => getComputedStyle(el).rotate)
  expect(tilted).not.toBe("none")
})

test("wide screen: the board stays in the page column, like every other section", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  const notes = [
    ["Aguinaldo llega el 20: separar ₡100.000 para el marchamo.", undefined],
    ["Llamar a la muni por el recibo de la basura", "Verde"],
    ["Comprar los regalos de Navidad: mamá, Sofi y el amigo secreto del trabajo.", "Celeste"],
    ["¿Cambiamos el plan del cel?", "Rosado"],
    ["Revisar el seguro del carro antes de enero", "Durazno"],
    ["Cena del 24 en la casa", undefined]
  ] as const
  for (const [body, color] of notes) await addNote(page, body, color)
  await card(page, "regalos").getByRole("button", { name: /^Lista: Comprar los regalos/ }).click()
  await expect(card(page, "regalos")).toHaveAttribute("data-done", "true")
  await page.setViewportSize({ width: 1280, height: 900 })
  await showBoard(page)
  const columns = await page.locator(".notes-board__grid").evaluate((el) => getComputedStyle(el).columnCount)
  expect(columns).toBe("2")
  // Same left edge and width as the sections around it.
  const box = (await board(page).boundingBox())!
  const more = (await page.getByTestId("more-section").boundingBox())!
  expect([Math.round(box.x), Math.round(box.width)]).toEqual([Math.round(more.x), Math.round(more.width)])
  await shot(page, "16-wide-board", false)
  expect(errors).toEqual([])
})

test("signed in as Pau from the start: her default colour is blue, David's notes stay yellow", async ({ page }) => {
  await signInAs(page, "Pau")
  const monthId = await localCall(page, "createMonthFromBase", {
    label: "Diciembre 2026", periodStart: "2026-12-01", salaryUsd: 3975, exchangeRate: 436, rateDate: "2026-11-30",
    payDate30: "2026-11-30", payDate15: "2026-12-15", excludeBaseIds: []
  }) as string
  await localCallAs(page, "David", "addNote", { kind: "month", monthId }, { body: "De David", color: "yellow" })
  await page.goto(`./?local=1#/mes/${monthId}`)
  await addNote(page, "De Pau")
  await expect(card(page, "De Pau")).toHaveAttribute("data-color", "blue")
  await expect(card(page, "De David")).toHaveAttribute("data-color", "yellow")
})
