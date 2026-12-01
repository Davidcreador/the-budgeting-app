// "Cerrar mes" / "Reabrir mes" (#/mes/:monthId/cerrar): an in-page confirmation step.
// Open month: says what closing does and warns (does not block) about what is still unpaid,
// per split, from pay_period_summary ("Falta por pagar", "n de m pagados") and the unpaid rows.
// Closed month: who closed it and when, and the reopening confirmation.
// Both are ordinary writes, recorded in the history by the database (who and when).
import { Backend } from "#backend/Backend"
import { BackendError, type MonthView } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { crc, dayMonth } from "#domain/Format"
import { GetMonthView } from "#queries/BudgetQueries"
import { Command, Component, Head, Router, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { closedLine } from "#components/MonthNav"
import { Alert, Loading, Page, PageHeader, TextLink } from "#components/Ui"
import { AppRoute } from "../../../routes.ts"

export const CloseMonthMessage = UiSchema.TaggedEnum({
  ClickedConfirm: { close: Schema.Boolean },
  SucceededCloseMonth: { closed: Schema.Boolean },
  FailedCloseMonth: { error: BackendError }
})

/** closeMonth / reopenMonth. */
export class SetMonthClosed extends Command.Service<SetMonthClosed>()("budget/SetMonthClosed", {
  args: { monthId: Schema.String, close: Schema.Boolean },
  success: CloseMonthMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ monthId, close }) =>
      (close ? backend.closeMonth(monthId) : backend.reopenMonth(monthId)).pipe(
        Effect.match({
          onSuccess: () => CloseMonthMessage.SucceededCloseMonth({ closed: close }),
          onFailure: (error) => CloseMonthMessage.FailedCloseMonth({ error })
        })
      )
    )
  )
}

const CloseModel = Schema.Struct({ busy: Schema.Boolean, error: Schema.NullOr(BackendError) })
type CloseModel = typeof CloseModel.Type

const CloseDef = Html.component({
  name: "CloseMonthPage",
  props: Schema.Struct({ monthId: Schema.String }),
  model: CloseModel,
  message: CloseMonthMessage,
  queries: { view: { query: GetMonthView, args: ({ props }) => ({ monthId: props.monthId }) } }
})

const AppNavigation = Router.navigable(AppRoute)

const Unpaid = CloseDef.fragment((h, view: MonthView) => {
  const withUnpaid = view.payPeriods.filter((p) => p.paidCount < p.expenseCount)
  if (withUnpaid.length === 0) {
    return h.p.class("small muted").attr("data-testid", "close-all-paid").children("Todos los gastos del mes están pagados.")
  }
  return h.div.class("warning").attr("role", "note").attr("data-testid", "close-unpaid").children(
    h.strong.children("Todavía hay gastos sin pagar"),
    h.span.class("small").children("Puede cerrar igual; quedan como están y se ven en el mes cerrado."),
    ...withUnpaid.map((p) => {
      const unpaid = view.expenses.filter((e) => e.payPeriodId === p.id && e.paidAt === null)
      return h.div.key(p.id).class("warning__split").attr("data-testid", `close-split-${p.slot}`).children(
        h.span.class("card__title").children(`Pago del ${dayMonth(p.payDate).replace(" ", " de ")}`),
        h.span.class("small").children(
          `${p.paidCount} de ${p.expenseCount} pagados · Falta por pagar `,
          h.strong.attr("data-testid", "close-left").children(crc(p.leftToPay))
        ),
        h.span.class("small muted").children(`Sin pagar (${unpaid.length}): ${unpaid.map((e) => e.name).join(", ")}`)
      )
    })
  )
})

const Content = CloseDef.fragment((h, model: CloseModel, view: MonthView) => {
  const s = view.summary
  const back = AppRoute.Month.href({ params: { monthId: s.monthId } })
  const closed = s.closedAt !== null
  return h.div.class("stack").children(
    PageHeader(h, { title: closed ? "Reabrir mes" : "Cerrar mes", eyebrow: s.label }).children(
      TextLink(h, back).children("Volver")
    ),
    closed
      ? h.section.class("card").attr("aria-labelledby", "reopen-title").attr("data-testid", "reopen-confirm").children(
        h.p.class("notice").attr("data-testid", "closed-month").children(closedLine(s)),
        h.h2.class("section-title").attr("id", "reopen-title").children(`¿Reabrir ${s.label}?`),
        h.ul.class("plain-list small").children(
          h.li.children("Se puede volver a agregar, cambiar, eliminar y deshacer."),
          h.li.children("Reabrirlo queda en el historial con su nombre y la hora."),
          h.li.children("Lo puede cerrar otra vez cuando quiera.")
        ),
        model.error !== null && Alert(h, errorText(model.error)),
        h.div.class("confirm__buttons").children(
          h.a.class("btn btn--outline").attr("href", back).children("No, volver"),
          h.button.class("btn btn--dark-block").attr("type", "button").disabled(model.busy)
            .on("click", CloseMonthMessage.ClickedConfirm({ close: false }))
            .children(model.busy ? "Reabriendo…" : "Sí, reabrir")
        )
      )
      : h.section.class("card").attr("aria-labelledby", "close-title").attr("data-testid", "close-confirm").children(
        h.h2.class("section-title").attr("id", "close-title").children(`¿Cerrar ${s.label}?`),
        h.ul.class("plain-list small").children(
          h.li.children("Ya no se puede agregar, cambiar, eliminar ni deshacer nada de este mes: gastos, extras, notas ni tipo de cambio."),
          h.li.children("Los números quedan como están. Nada se borra."),
          h.li.children("Se puede reabrir. Cerrar y reabrir quedan en el historial con quién y cuándo.")
        ),
        Unpaid(h, view),
        model.error !== null && Alert(h, errorText(model.error)),
        h.div.class("confirm__buttons").children(
          h.a.class("btn btn--outline").attr("href", back).children("No, volver"),
          h.button.class("btn btn--dark-block").attr("type", "button").disabled(model.busy)
            .on("click", CloseMonthMessage.ClickedConfirm({ close: true }))
            .children(model.busy ? "Cerrando…" : "Sí, cerrar mes")
        )
      )
  )
})

export const CloseMonthPageNoDeps = CloseDef.make({
  init: () => ({ busy: false, error: null }),
  update: {
    ClickedConfirm: ($, { close }) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(SetMonthClosed.make({ monthId: $.props.monthId, close })),
    // The close is done (written and recorded) before anything visual: the Mes screen then plays
    // the short closing effect (efecto=cierre), which can never delay or undo it.
    SucceededCloseMonth: ($, { closed }) =>
      $.evolve({ busy: false }).run(
        AppNavigation.Month.replace({
          params: { monthId: $.props.monthId },
          search: closed ? { efecto: "cierre" } : {}
        }).pipe(Command.asNoop)
      ),
    FailedCloseMonth: ($, { error }) => $.evolve({ busy: false, error })
  },
  head: ({ queries }) => [
    Head.title(AsyncResult.isSuccess(queries.view) && queries.view.value.summary.closedAt !== null ? "Reabrir mes" : "Cerrar mes")
  ],
  view: (h, model) =>
    Page(h, "Cerrar mes").children(
      AsyncResult.match(h.queries.view, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar el mes.")
        },
        onSuccess: ({ value }) => Content(h, model, value)
      })
    )
})

export const CloseMonthPage = CloseMonthPageNoDeps.pipe(Component.provide([GetMonthView.layer, SetMonthClosed.layer]))
