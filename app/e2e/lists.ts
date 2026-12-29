// Helpers for the shopping list tests (Súper).
import type { Page } from "@playwright/test"
import { expect, localCall, localSql } from "./fixtures.ts"

export const h1 = (page: Page) => page.getByRole("heading", { level: 1 })
export const line = (page: Page, name: string) =>
  page.getByTestId("shop-line").filter({ has: page.locator(".row__name", { hasText: new RegExp(`^En el carrito: ${name}$`) }) })
export const tick = (page: Page, name: string) => line(page, name).getByTestId("line-toggle").click()
export const product = (page: Page) => page.getByRole("textbox", { name: "Producto", exact: true })
export const card = (page: Page, name: string) => page.getByTestId("open-list").filter({ hasText: name })

/** Adds usual products: [name, quantity, unit price, note]. */
export const seedUsual = async (page: Page, products: ReadonlyArray<readonly [string, string | null, number | null, string?]>) => {
  for (const [name, quantity, unitPriceCrc, note] of products) {
    await localCall(page, "addUsualProduct", { name, quantity, unitPriceCrc, note: note ?? null })
  }
}

/** Súper › Nueva lista › (name) › how to start. Ends on the new list; returns its id. */
export const newList = async (page: Page, options: { from: "usual" | "empty"; name?: string; pay?: string }) => {
  await page.getByTestId("tab-super").click()
  await page.getByTestId("new-list").click()
  await expect(h1(page)).toHaveText("Nueva lista")
  if (options.name !== undefined) await page.getByRole("textbox", { name: "Nombre (opcional)" }).fill(options.name)
  if (options.pay !== undefined) await page.getByTestId("pay-choice").filter({ hasText: options.pay }).click()
  await page.getByTestId(`start-${options.from}`).click()
  await expect(page.getByTestId("list-bar")).toBeVisible()
  return /#\/super\/([0-9a-f-]{36})$/.exec(page.url())![1]!
}

/** A list as the database has it. */
export const listInDb = async (page: Page, id: string) =>
  (await localSql<{ name: string; state: string; n: number; c: number; u: number; total: number; cart: number; left: number; paid: number | null; slot: number | null; expense: string | null }>(
    page,
    `select name, state, item_count::int n, checked_count::int c, unpriced_count::int u, total_estimated::int total, in_cart::int cart,
            left_to_buy::int "left", paid_crc::int paid, slot::int slot, expense_name expense from public.grocery_lists where list_id = $1`,
    [id]
  ))[0]!
