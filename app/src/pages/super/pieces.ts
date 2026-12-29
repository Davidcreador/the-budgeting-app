// View functions shared by the Súper screens (stateless; generic over the caller's messages).
import { crc, dayMonth, whenShort } from "#domain/Format"
import {
  listPayLabel,
  type PayPeriodChoice,
  quantityText,
  type ShoppingLine,
  type ShoppingList,
  unpricedText
} from "#domain/Groceries"
import type { BackendError } from "#domain/Budget"
import type { Html } from "@effect/ui/html"
import type { AsyncResult } from "effect/reactivity"
import { CheckIcon, ChevronIcon } from "#components/Ui"
import { SymbolIcon } from "#components/Icon"
import { storeRowClass, StoreTag } from "#components/GroceryStores"
import { AppRoute } from "../../routes.ts"

export const listHref = (listId: string) => AppRoute.ShoppingList.href({ params: { listId } })

/** The error a failed query carries, if it is one of ours. */
export const failureOf = (result: AsyncResult.Failure<unknown, BackendError>): BackendError | undefined =>
  result.cause.reasons.find((r) => r._tag === "Fail")?.error

/** What a list costs: what was paid once it is known, else the estimate (of the cart when finished). */
export const listAmount = (list: ShoppingList): { readonly text: string; readonly label: string } =>
  list.paidCrc !== null
    ? { text: crc(list.paidCrc), label: "pagado" }
    : { text: crc(list.state === "finished" ? list.inCart : list.totalEstimated), label: "estimado" }

const joined = (parts: ReadonlyArray<string | null | undefined | false>) =>
  parts.filter((x): x is string => typeof x === "string" && x !== "").join(" · ")

export const Progress = <M>(h: Html.H<M>, list: ShoppingList) =>
  h.div.class("progress").attr("role", "progressbar").attr("aria-label", `En el carrito: ${list.name}`)
    .attr("aria-valuemin", "0").attr("aria-valuemax", String(Math.max(list.itemCount, 1))).attr("aria-valuenow", String(list.checkedCount))
    .children(h.div.class("progress__bar").style({
      width: `${list.itemCount === 0 ? 0 : Math.round((list.checkedCount / list.itemCount) * 100)}%`
    }))

/** An open list on the overview: name, its part of the month, how far it is and what it costs. */
export const OpenListCard = <M>(h: Html.H<M>, list: ShoppingList) => {
  const amount = listAmount(list)
  const pay = listPayLabel(list)
  return h.a.key(list.id).class("card list-card").attr("href", listHref(list.id)).attr("data-testid", "open-list")
    .attr("data-list-id", list.id).children(
      h.span.class("list-card__head").children(
        h.span.class("list-card__name").attr("data-testid", "list-name").children(list.name),
        h.span.class("list-card__amount").children(
          h.span.attr("data-testid", "list-amount").children(amount.text),
          h.span.class("small muted").children(` ${amount.label}`)
        )
      ),
      Progress(h, list),
      h.span.class("list-card__foot small muted").children(
        h.span.attr("data-testid", "list-progress").children(
          list.itemCount === 0
            ? "Todavía sin productos"
            : joined([`${list.checkedCount} de ${list.itemCount} en el carrito`, unpricedText(list.unpricedCount)])
        ),
        h.span.class("list-card__pay", pay !== null && "is-attached").attr("data-testid", "list-pay").children(pay ?? "Sin asignar")
      )
    )
}

/** A finished (or attached) list as one row: name, a short detail, the amount. */
export const ListRow = <M>(h: Html.H<M>, list: ShoppingList, options: { readonly testId: string; readonly detail: string }) => {
  const amount = listAmount(list)
  return h.a.key(list.id).class("row row__link list-row").attr("href", listHref(list.id)).attr("data-testid", options.testId)
    .attr("data-list-id", list.id).children(
      SymbolIcon(h, "super"),
      h.span.class("grocery-name").children(
        h.span.class("row__name").children(list.name),
        h.span.class("small muted").children(options.detail)
      ),
      h.span.class("row__amount past-amount").children(amount.text, h.span.class("small muted").children(amount.label)),
      ChevronIcon(h)
    )
}

/** "hoy 3:41 p. m. · 12 de 14 · Pago 30 · 30 noviembre" */
export const finishedDetail = (list: ShoppingList): string =>
  joined([
    list.finishedAt !== null && whenShort(list.finishedAt),
    `${list.checkedCount} de ${list.itemCount}`,
    listPayLabel(list)
  ])

/**
 * "¿De cuál pago sale?": the splits of the open months, and "Sin asignar". A split the list is
 * already attached to is shown even when its month has closed (it can be kept or left).
 */
export const PayChoices = <M>(h: Html.H<M>, options: {
  readonly choices: ReadonlyArray<PayPeriodChoice>
  readonly selected: string | null
  readonly current?: ShoppingList | undefined
  readonly onChoose: (payPeriodId: string | null) => M
  readonly disabled: boolean
}) => {
  const button = (id: string | null, title: string, detail: string) =>
    h.button.key(id ?? "none").class("choice choice--detail").attr("type", "button")
      .attr("aria-pressed", options.selected === id ? "true" : "false").attr("data-testid", "pay-choice")
      .disabled(options.disabled).on("click", options.onChoose(id)).children(
        h.span.class("card__title").children(title),
        h.span.class("small").children(detail)
      )
  const kept = options.current
  const closed = kept !== undefined && kept.payPeriodId !== null && kept.slot !== null && kept.payDate !== null &&
    !options.choices.some((c) => c.payPeriodId === kept.payPeriodId)
  return h.div.class("field").attr("role", "group").attr("aria-label", "¿De cuál pago sale? (opcional)").attr("data-testid", "pay-choices").children(
    h.span.class("field__label").attr("aria-hidden", "true").children("¿De cuál pago sale? (opcional)"),
    h.div.class("pay-choices").children(
      button(null, "Sin asignar", "Se puede elegir después."),
      closed && button(kept.payPeriodId, `Pago ${kept.slot}`, `${dayMonth(kept.payDate ?? "")} · ${kept.monthLabel ?? ""}, ya cerrado`),
      ...options.choices.map((c) => button(c.payPeriodId, `Pago ${c.slot}`, `${dayMonth(c.payDate)} · ${c.monthLabel}`))
    )
  )
}

/** A line that cannot be ticked any more (a finished or deleted list). */
export const StaticLine = <M>(h: Html.H<M>, item: ShoppingLine) => {
  const bought = item.checkedAt !== null
  const detail = joined([quantityText(item), bought && item.checkedByName])
  return h.div.key(item.id).class("row", bought && "row--paid", storeRowClass(item)).attr("data-testid", "past-line").children(
    bought && h.span.class("row__check row__check--static").attr("aria-hidden", "true").children(
      h.span.class("row__circle").children(CheckIcon(h))
    ),
    h.span.class("grocery-name").children(
      h.span.class("row__name").children(item.name, h.span.class("row__tags").children(StoreTag(h, item))),
      item.note !== null && h.span.class("grocery-note").children(item.note),
      detail !== "" && h.span.class("small muted").children(detail)
    ),
    item.priceCrc !== null && h.span.class("row__amount").children(crc(item.priceCrc))
  )
}
