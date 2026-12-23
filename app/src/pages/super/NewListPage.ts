// "Nueva lista" (#/super/nueva). The name and the pay split are optional; the button that says how
// to start is the one that creates the list:
//   "Usar la lista de siempre"  every usual product, in one tap
//   "Empezar vacía"             products are written by hand
//   "Copiar otra lista"         the same products as an earlier list
import { Backend } from "#backend/Backend"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { costaRicaDate, crc, MONTH_NAMES } from "#domain/Format"
import { LIST_NAME_MAX, NewShoppingList, type ShoppingList, type ShoppingOverview } from "#domain/Groceries"
import { GetShoppingOverview, ListPayPeriodChoices, ListShoppingLists } from "#queries/GroceryQueries"
import { Command, Component, Head, Router, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { SymbolIcon } from "#components/Icon"
import { Alert, Loading, Page, PageHeader, TextField, TextLink } from "#components/Ui"
import { AppRoute } from "../../routes.ts"
import { failureOf, finishedDetail, PayChoices } from "./pieces.ts"

export const NewListMessage = UiSchema.TaggedEnum({
  UpdatedName: { value: Schema.String },
  ChosePay: { payPeriodId: Schema.NullOr(Schema.String) },
  ToggledCopies: {},
  ClickedStart: { from: NewShoppingList.fields.from, copyOf: Schema.NullOr(Schema.String) },
  SucceededCreate: { listId: Schema.String },
  FailedCreate: { error: BackendError }
})

export class CreateShoppingList extends Command.Service<CreateShoppingList>()("groceries/CreateShoppingList", {
  args: { input: NewShoppingList },
  success: NewListMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ input }) =>
      backend.createShoppingList(input).pipe(
        Effect.match({
          onSuccess: (listId) => NewListMessage.SucceededCreate({ listId }),
          onFailure: (error) => NewListMessage.FailedCreate({ error })
        })
      )
    )
  )
}

const AppNavigation = Router.navigable(AppRoute)

const NewListDef = Html.component({
  name: "NewListPage",
  model: Schema.Struct({
    name: Schema.String,
    payPeriodId: Schema.NullOr(Schema.String),
    showCopies: Schema.Boolean,
    busy: Schema.Boolean,
    error: Schema.NullOr(BackendError)
  }),
  message: NewListMessage,
  queries: {
    overview: { query: GetShoppingOverview, args: () => ({}) },
    pays: { query: ListPayPeriodChoices, args: () => ({}) },
    finished: { query: ListShoppingLists, args: ({ model }) => (model.showCopies ? { state: "finished" as const } : undefined) }
  }
})
type Model = typeof NewListDef.model.Type

/** "Compra del 22 dic": the name the database gives a list without one (grocery_default_name). */
export const defaultListName = (now: Date): string => {
  const [, m, d] = costaRicaDate(now).split("-").map(Number)
  return `Compra del ${d} ${(MONTH_NAMES[(m ?? 1) - 1] ?? "").slice(0, 3)}`
}

const Copies = NewListDef.fragment((h, model: Model, open: ReadonlyArray<ShoppingList>) =>
  AsyncResult.match(h.queries.finished, {
    onInitial: () => Loading(h, "Cargando listas…"),
    onFailure: () => Alert(h, "No se pudieron cargar las listas."),
    onSuccess: ({ value }: { readonly value: ReadonlyArray<ShoppingList> }) =>
      h.div.class("choices choices--stacked").attr("id", "copias").attr("role", "group").attr("aria-label", "Lista que quiere copiar").children(
        ...[...open, ...value].map((list) =>
          h.button.key(list.id).class("choice choice--detail").attr("type", "button").attr("data-testid", "copy-choice").disabled(model.busy)
            .on("click", NewListMessage.ClickedStart({ from: "copy", copyOf: list.id })).children(
              h.span.class("card__title").children(list.name),
              h.span.class("small").children(
                list.state === "finished" ? `Terminada ${finishedDetail(list)}` : `Abierta · ${list.itemCount} productos`
              )
            )
        )
      )
  }))

const Content = NewListDef.fragment((h, model: Model, o: ShoppingOverview) => {
  const usual = o.usualCount > 0
  const start = (from: "usual" | "empty", primary: boolean, title: string, detail: string) =>
    h.button.key(from).class("start-choice", primary && "start-choice--primary").attr("type", "button")
      .attr("data-testid", `start-${from}`).disabled(model.busy)
      .on("click", NewListMessage.ClickedStart({ from, copyOf: null })).children(
        SymbolIcon(h, from === "usual" ? "receipt" : "plus"),
        h.span.class("card__grow").children(
          h.span.class("card__title").children(title),
          h.span.class("small").children(detail)
        )
      )
  return h.div.class("stack").children(
    TextField(h, {
      id: "nombre",
      label: "Nombre (opcional)",
      value: model.name,
      placeholder: defaultListName(new Date()),
      disabled: model.busy,
      error: model.name.trim().length > LIST_NAME_MAX && `Máximo ${LIST_NAME_MAX} letras.`,
      onInput: (value) => NewListMessage.UpdatedName({ value })
    }),
    AsyncResult.isSuccess(h.queries.pays) && h.queries.pays.value.length > 0 && PayChoices(h, {
      choices: h.queries.pays.value,
      selected: model.payPeriodId,
      onChoose: (payPeriodId) => NewListMessage.ChosePay({ payPeriodId }),
      disabled: model.busy
    }),
    h.section.class("split").attr("aria-labelledby", "start-title").children(
      h.h2.class("section-title").attr("id", "start-title").children("¿Cómo quiere empezar?"),
      usual && start(
        "usual", true, "Usar la lista de siempre",
        `${o.usualCount} ${o.usualCount === 1 ? "producto" : "productos"} · ${crc(o.usualTotal)}. Después quita lo que no necesite.`
      ),
      start("empty", !usual, "Empezar vacía", "Usted escribe lo que hace falta."),
      !usual && h.p.class("small muted").children(
        "Cuando anoten la lista de siempre, aquí podrán empezar con ella de un toque."
      ),
      o.open.length + o.finishedCount > 0 &&
        h.button.class("text-link start-copy").attr("type", "button").attr("aria-expanded", model.showCopies ? "true" : "false")
          .attr("data-testid", "start-copy").on("click", NewListMessage.ToggledCopies())
          .children(SymbolIcon(h, "copy"), "Copiar otra lista"),
      model.showCopies && Copies(h, model, o.open)
    ),
    model.error !== null && Alert(h, errorText(model.error))
  )
})

export const NewListPageNoDeps = NewListDef.make({
  init: () => ({ name: "", payPeriodId: null, showCopies: false, busy: false, error: null }),
  update: {
    UpdatedName: ($, { value }) => $.evolve({ name: value, error: null }),
    ChosePay: ($, { payPeriodId }) => $.evolve({ payPeriodId, error: null }),
    ToggledCopies: ($) => $.evolve({ showCopies: !$.model.showCopies }),
    ClickedStart: ($, { copyOf, from }) => {
      const name = $.model.name.trim()
      if ($.model.busy || name.length > LIST_NAME_MAX) return $.model
      return $.evolve({ busy: true, error: null }).run(
        CreateShoppingList.make({ input: { name: name === "" ? null : name, payPeriodId: $.model.payPeriodId, from, copyOf } })
      )
    },
    // Replace: the back gesture goes to the lists, not to this form.
    SucceededCreate: ($, { listId }) =>
      $.evolve({ busy: false }).run(AppNavigation.ShoppingList.replace({ params: { listId } }).pipe(Command.asNoop)),
    FailedCreate: ($, { error }) => $.evolve({ busy: false, error })
  },
  head: () => [Head.title("Nueva lista")],
  view: (h, model) =>
    Page(h, "Nueva lista").children(
      PageHeader(h, { title: "Nueva lista", eyebrow: "Súper" }).children(TextLink(h, AppRoute.Groceries.href()).children("Cancelar")),
      AsyncResult.match(h.queries.overview, {
        onInitial: () => Loading(h),
        onFailure: (result) => {
          const error = failureOf(result)
          return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar.")
        },
        onSuccess: ({ value }) => Content(h, model, value)
      })
    )
})

export const NewListPage = NewListPageNoDeps.pipe(
  Component.provide([GetShoppingOverview.layer, ListPayPeriodChoices.layer, ListShoppingLists.layer, CreateShoppingList.layer])
)
