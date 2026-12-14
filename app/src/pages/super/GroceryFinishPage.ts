// "Terminar compra" (#/super/terminar): what stayed out of the cart, what was paid at the till
// (optional), and whether to note that amount on one of the month's unpaid expenses, which then
// becomes paid with it as its real amount (recorded in the month's history). The next visit to
// "Súper" starts a new trip from the usual list.
import { Backend } from "#backend/Backend"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { crc, dayMonth, parseColones, typedColones } from "#domain/Format"
import { type GroceryTarget, type GroceryTrip, quantityText } from "#domain/Groceries"
import { GetGroceryTrip, ListGroceryTargets } from "#queries/GroceryQueries"
import { Command, Component, Head, Router, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, Loading, Page, PageHeader, TextField, TextLink } from "#components/Ui"
import { AppRoute } from "../../routes.ts"

export const GroceryFinishMessage = UiSchema.TaggedEnum({
  UpdatedPaid: { value: Schema.String },
  ChoseTarget: { expenseId: Schema.NullOr(Schema.String) },
  ClickedShowAll: {},
  SubmittedForm: { tripId: Schema.String },
  SucceededFinish: {},
  FailedFinish: { error: BackendError }
})

export class FinishGroceryTrip extends Command.Service<FinishGroceryTrip>()("groceries/FinishGroceryTrip", {
  args: { tripId: Schema.String, paidCrc: Schema.NullOr(Schema.Number), expenseId: Schema.NullOr(Schema.String) },
  success: GroceryFinishMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ expenseId, paidCrc, tripId }) =>
      backend.finishGroceryTrip(tripId, paidCrc, expenseId).pipe(
        Effect.match({
          onSuccess: () => GroceryFinishMessage.SucceededFinish(),
          onFailure: (error) => GroceryFinishMessage.FailedFinish({ error })
        })
      )
    )
  )
}

const AppNavigation = Router.navigable(AppRoute)

const FinishDef = Html.component({
  name: "GroceryFinishPage",
  model: Schema.Struct({
    paid: Schema.String,
    expenseId: Schema.NullOr(Schema.String),
    showAll: Schema.Boolean,
    needsPaid: Schema.Boolean,
    busy: Schema.Boolean,
    error: Schema.NullOr(BackendError)
  }),
  message: GroceryFinishMessage,
  queries: {
    trip: { query: GetGroceryTrip, args: () => ({}) },
    targets: { query: ListGroceryTargets, args: () => ({}) }
  }
})

type Model = typeof FinishDef.model.Type

/** How the amount typed compares with the estimate of what is in the cart. */
export const paidHint = (paid: number | undefined, estimated: number): string =>
  paid === undefined
    ? `Estimado de lo que lleva: ${crc(estimated)}.`
    : paid === estimated
    ? "Igual al estimado."
    : paid > estimated
    ? `${crc(paid - estimated)} más que el estimado.`
    : `${crc(estimated - paid)} menos que el estimado.`

const TargetChoices = FinishDef.fragment((h, model: Model, targets: ReadonlyArray<GroceryTarget>) => {
  const food = targets.filter((t) => t.isFood)
  // The food expenses first; the rest only when asked for (or when there is no food expense).
  const shown = model.showAll || food.length === 0 ? targets : food
  const choice = (key: string, expenseId: string | null, label: string, detail: string) =>
    h.button.key(key).class("choice choice--detail").attr("type", "button")
      .attr("aria-pressed", model.expenseId === expenseId ? "true" : "false").attr("data-testid", "grocery-target")
      .disabled(model.busy)
      .on("click", GroceryFinishMessage.ChoseTarget({ expenseId })).children(
        h.span.class("card__title").children(label),
        h.span.class("small").children(detail)
      )
  return h.div.class("field").attr("role", "group").attr("aria-label", "Anotarlo en un gasto del mes").children(
    h.span.class("field__label").attr("aria-hidden", "true").children("Anotarlo en un gasto del mes"),
    h.div.class("choices choices--stacked").children(
      choice("none", null, "No anotar", "Solo se cierra la lista."),
      ...shown.map((t) =>
        choice(t.expenseId, t.expenseId, `${t.name} · ${dayMonth(t.payDate)}`, `${t.monthLabel} · plan ${crc(t.amountCrc)} · sin pagar`)
      )
    ),
    !model.showAll && food.length > 0 && targets.length > food.length &&
      h.button.class("text-link").attr("type", "button").on("click", GroceryFinishMessage.ClickedShowAll()).children("Ver otros gastos"),
    h.span.class("small muted").attr("data-testid", "grocery-target-hint").children(
      model.expenseId === null
        ? "El presupuesto del mes no cambia."
        : "Ese gasto queda pagado con lo que pagó como monto real. El plan no cambia, y queda en el historial."
    )
  )
})

const Content = FinishDef.fragment((h, model: Model, trip: GroceryTrip) => {
  const missing = trip.items.filter((i) => i.checkedAt === null)
  const targets = AsyncResult.isSuccess(h.queries.targets) ? h.queries.targets.value : []
  return h.form.class("stack").attr("aria-label", "Terminar compra").attr("novalidate", "")
    .on("submit", GroceryFinishMessage.SubmittedForm({ tripId: trip.id })).children(
      h.section.class("card").attr("data-testid", "finish-summary").children(
        h.span.class("big-number").attr("data-testid", "finish-progress").children(`${trip.checkedCount} de ${trip.itemCount} en el carrito`),
        h.span.class("small muted").children(
          "Estimado de lo que lleva: ",
          h.strong.attr("data-testid", "finish-in-cart").children(crc(trip.inCart))
        )
      ),
      missing.length > 0 &&
        h.section.class("split").attr("data-testid", "finish-missing").children(
          h.h2.class("section-title").children(`No se compró (${missing.length})`),
          h.div.class("rows").children(
            ...missing.map((i) =>
              h.div.key(i.id).class("row").children(
                h.span.class("grocery-name").children(
                  h.span.class("row__name").children(i.name),
                  i.quantity !== null && h.span.class("small muted").children(quantityText(i))
                ),
                i.priceCrc !== null && h.span.class("row__amount").children(crc(i.priceCrc))
              )
            )
          ),
          h.span.class("small muted").children(
            "Lo que está en la lista de siempre vuelve a salir en la próxima compra. Lo de \"solo esta vez\" no."
          )
        ),
      TextField(h, {
        id: "pagado",
        label: "¿Cuánto pagó en caja? (opcional)",
        value: model.paid,
        placeholder: "0",
        inputMode: "numeric",
        big: true,
        disabled: model.busy,
        error: model.needsPaid && "Escriba cuánto pagó para anotarlo en ese gasto.",
        hint: paidHint(parseColones(model.paid), trip.inCart),
        onInput: (value) => GroceryFinishMessage.UpdatedPaid({ value: typedColones(value) })
      }),
      TargetChoices(h, model, targets),
      model.error !== null && Alert(h, errorText(model.error)),
      h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(model.busy)
        .children(model.busy ? "Terminando…" : "Terminar compra")
    )
})

export const GroceryFinishPageNoDeps = FinishDef.make({
  init: () => ({ paid: "", expenseId: null, showAll: false, needsPaid: false, busy: false, error: null }),
  update: {
    UpdatedPaid: ($, { value }) => $.evolve({ paid: value, needsPaid: false, error: null }),
    ChoseTarget: ($, { expenseId }) => $.evolve({ expenseId, needsPaid: false, error: null }),
    ClickedShowAll: ($) => $.evolve({ showAll: true }),
    SubmittedForm: ($, { tripId }) => {
      if ($.model.busy) return $.model
      const paid = parseColones($.model.paid)
      if ($.model.expenseId !== null && paid === undefined) return $.evolve({ needsPaid: true })
      return $.evolve({ busy: true, needsPaid: false, error: null }).run(
        FinishGroceryTrip.make({ tripId, paidCrc: paid ?? null, expenseId: $.model.expenseId })
      )
    },
    // Replace: the back gesture must not return to a trip that is already finished.
    SucceededFinish: ($) => $.evolve({ busy: false }).run(AppNavigation.Groceries.replace().pipe(Command.asNoop)),
    FailedFinish: ($, { error }) => $.evolve({ busy: false, error })
  },
  head: () => [Head.title("Terminar compra")],
  view: (h, model) =>
    Page(h, "Terminar compra").children(
      PageHeader(h, { title: "Terminar compra", eyebrow: "Súper" }).children(
        TextLink(h, AppRoute.Groceries.href()).children("Volver")
      ),
      AsyncResult.match(h.queries.trip, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar la compra.")
        },
        onSuccess: ({ value }) => Content(h, model, value)
      })
    )
})

export const GroceryFinishPage = GroceryFinishPageNoDeps.pipe(
  Component.provide([GetGroceryTrip.layer, ListGroceryTargets.layer, FinishGroceryTrip.layer])
)
