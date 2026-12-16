import { SymbolIcon, expenseIcon } from "#components/Icon"
// "Gastos base" (#/gastos-base?mes=<monthId>): the template copied into new months, per split,
// with their default amounts. Active ones first; deactivated ones below (they can be
// reactivated; nothing is ever deleted). Tapping one opens its edit screen.
import type { BaseExpense } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { crc } from "#domain/Format"
import { ListAllBaseExpenses } from "#queries/BudgetQueries"
import { Component, Head } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, ChevronIcon, Loading, Page, PageHeader, PlusIcon, TextLink } from "#components/Ui"
import { AppRoute } from "../../routes.ts"

/**
 * Where "Volver" of the base expense screens goes: the month they were opened from
 * (`?mes=<id>`), "Nuevo mes" (`?mes=nuevo`), else home.
 */
export const backHref = (monthId: string | null) =>
  monthId === "nuevo"
    ? AppRoute.NewMonth.href()
    : monthId !== null
    ? AppRoute.Month.href({ params: { monthId } })
    : AppRoute.Home.href()

const searchOf = (monthId: string | null) => (monthId !== null ? { mes: monthId } : {})

const Def = Html.component({
  name: "BaseExpensesPage",
  props: Schema.Struct({ fromMonthId: Schema.NullOr(Schema.String) }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: { base: { query: ListAllBaseExpenses, args: () => ({}) } }
})

const Item = Def.fragment((h, b: BaseExpense) =>
  h.a.key(b.id).class("extra-item base-item")
    .attr("href", AppRoute.EditBaseExpense.href({ params: { baseId: b.id }, search: searchOf(h.props.fromMonthId) }))
    .attr("data-testid", "base-item").attr("data-base-id", b.id)
    .attr("aria-label", `${b.name}, ${crc(b.defaultAmountCrc)}${b.active ? "" : ", desactivado"}. Editar`)
    .children(
      SymbolIcon(h, expenseIcon(b.name)),
      h.span.class("card__grow").children(
        h.span.children(b.name),
        b.note !== null && h.span.class("extra-item__sub").children(b.note)
      ),
      h.span.class("row__amount").attr("data-testid", "base-amount").children(crc(b.defaultAmountCrc)),
      ChevronIcon(h)
    ))

const Group = Def.fragment((h, title: string, testId: string, items: ReadonlyArray<BaseExpense>) =>
  h.section.class("split").attr("data-testid", testId).attr("aria-label", title).children(
    h.div.class("split__head").children(
      h.h2.class("section-title").children(title),
      h.span.class("small muted").children(`${items.length} ${items.length === 1 ? "gasto" : "gastos"}`)
    ),
    items.length === 0
      ? h.p.class("small muted").children("Ninguno.")
      : h.div.class("rows").children(...items.map((b) => Item(h, b)))
  ))

export const BaseExpensesPageNoDeps = Def.make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title("Gastos base")],
  view: (h) =>
    Page(h, "Gastos base").children(
      PageHeader(h, { title: "Gastos base", eyebrow: "Se copian a cada mes nuevo" }).children(
        TextLink(h, backHref(h.props.fromMonthId)).children("Volver")
      ),
      h.p.class("small muted").children(
        "Son la plantilla de cada mes. Al cambiar uno, se actualiza el mes actual y los siguientes que estén abiertos, menos los gastos ya pagados o cambiados a mano."
      ),
      AsyncResult.match(h.queries.base, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudieron cargar los gastos base.")
        },
        onSuccess: ({ value }) => {
          const active = value.filter((b) => b.active)
          const inactive = value.filter((b) => !b.active)
          return h.div.class("stack").children(
            Group(h, "Pago 30", "base-30", active.filter((b) => b.periodSlot === 30)),
            Group(h, "Pago 15", "base-15", active.filter((b) => b.periodSlot === 15)),
            inactive.length > 0 && Group(h, "Desactivados", "base-inactive", inactive)
          )
        }
      }),
      h.a.class("btn btn--accent-outline").attr("href", AppRoute.NewBaseExpense.href({ search: searchOf(h.props.fromMonthId) }))
        .children(PlusIcon(h), "Agregar gasto base")
    )
})

export const BaseExpensesPage = BaseExpensesPageNoDeps.pipe(Component.provide([ListAllBaseExpenses.layer]))
