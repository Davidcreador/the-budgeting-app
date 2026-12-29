// The supermarket of a grocery line: the row's colour, the tag next to the name, and the
// estimate split per supermarket. Colours are classes (`store--blue`, see components.css),
// keyed by grocery_stores.color; the name is always written too, never colour alone.
import { crc } from "#domain/Format"
import { type GroceryStore, hasStores, type StoreTotal } from "#domain/Groceries"
import type { Html } from "@effect/ui/html"

type Stored = { readonly storeId: string | null; readonly storeName: string | null; readonly storeColor: string | null }

/** The choices of a "Supermercado" drop-down: none first (value ""), then the supermarkets. */
export const storeOptions = (stores: ReadonlyArray<GroceryStore>, current: string) => [
  { value: "", label: "Sin supermercado" },
  // A hidden supermarket is offered only on the product that already has it.
  ...stores.filter((s) => s.active || s.id === current).map((s) => ({ value: s.id, label: s.active ? s.name : `${s.name} (oculto)` }))
]

/** Classes for a row bought at a supermarket: a soft tint of its colour. */
export const storeRowClass = (line: Stored): string | false =>
  line.storeId !== null && `store-row store--${line.storeColor ?? "none"}`

/** The supermarket's name next to the product. */
export const StoreTag = <M>(h: Html.H<M>, line: Stored) =>
  line.storeId !== null &&
  h.span.class(`store-tag store--${line.storeColor ?? "none"}`).attr("data-testid", "grocery-store").children(line.storeName ?? "")

const products = (n: number) => `${n} ${n === 1 ? "producto" : "productos"}`

/**
 * "Por supermercado": one row per supermarket with its estimate. `list` = the usual list,
 * `trip` = an open list (also what is left to buy there), `past` = a finished list
 * (what was paid there when it was written, else the estimate of what was bought). Nothing is shown until some line has a supermarket.
 */
export const StoreTotals = <M>(h: Html.H<M>, mode: "list" | "trip" | "past", stores: ReadonlyArray<StoreTotal>) => {
  // A finished list whose amounts were written per supermarket shows those; the estimate goes below the name.
  const paid = mode === "past" && stores.some((s) => s.paidCrc !== null)
  return hasStores(stores) &&
  h.section.class("card store-totals").attr("aria-labelledby", "store-totals-title").attr("data-testid", "store-totals").children(
    h.div.class("split__head").children(
      h.h2.class("section-title").attr("id", "store-totals-title").children("Por supermercado"),
      h.span.class("small muted").attr("data-testid", "store-totals-kind")
        .children(paid ? "Pagado" : mode === "past" ? "Estimado de lo comprado" : "Estimado")
    ),
    h.ul.class("store-totals__list").children(
      ...stores.map((store) =>
        h.li.key(store.storeId ?? "none").class("store-totals__row", `store--${store.storeColor ?? "none"}`)
          .attr("data-testid", "store-total").attr("data-store", store.storeName ?? "Sin supermercado")
          .children(
            h.span.class("store-totals__swatch").attr("aria-hidden", "true"),
            h.span.class("grocery-name").children(
              h.span.class("store-totals__name").children(store.storeName ?? "Sin supermercado"),
              h.span.class("small muted").attr("data-testid", "store-total-detail").children(
                mode === "list"
                  ? products(store.itemCount)
                  : mode === "trip"
                  ? `${store.checkedCount} de ${store.itemCount} en el carrito · falta ${crc(store.leftToBuy)}`
                  : paid
                  ? `${store.checkedCount} de ${store.itemCount} comprados · estimado ${crc(store.inCart)}`
                  : `${store.checkedCount} de ${store.itemCount} comprados`
              )
            ),
            h.span.class("row__amount", paid && store.paidCrc === null && "muted").attr("data-testid", "store-total-amount")
              .children(paid ? (store.paidCrc !== null ? crc(store.paidCrc) : "Sin anotar") : crc(mode === "past" ? store.inCart : store.totalEstimated))
          )
      )
    )
  )
}
