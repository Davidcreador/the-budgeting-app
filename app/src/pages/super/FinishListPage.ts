// "Terminar compra" (#/super/:listId/terminar): what stays out, what was paid (optional) and, only
// once an amount is written, where to note it in the budget:
//   - the list is attached to a pay split: that split's "Comida" is chosen already; also a new
//     expense there, any other expense, or not noting it. An expense that is paid already is
//     offered too: the amount is ADDED to what it carries, and the screen says what it carries,
//     what it would carry, and when that goes over its plan (all from grocery_finish_targets)
//   - not attached (or its month is closed): "No anotar" is chosen; the open expenses are offered
// With products of two or more supermarkets in the cart there is one receipt per supermarket: the
// amount of each can be written instead, and the total is their sum. With one supermarket the
// amount is that supermarket's. Either way it is kept per supermarket (grocery_store_spending).
// The button says exactly what will happen. The noting itself is grocery_finish_list: an ordinary
// change of an expense, with its history, refused in a closed month.
import { Backend } from "#backend/Backend"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { colonesField, crc, parseColones, typedColones } from "#domain/Format"
import {
  FinishInput,
  type FinishTarget,
  listPayLabel,
  payLabel,
  type ShoppingList,
  type ShoppingListDetail,
  type StoreTotal,
  unpricedText
} from "#domain/Groceries"
import { GetShoppingList, ListFinishTargets } from "#queries/GroceryQueries"
import { Command, Component, Head, Router, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, Loading, Page, PageHeader, TextField, TextLink } from "#components/Ui"
import { AppRoute } from "../../routes.ts"
import { failureOf, listHref } from "./pieces.ts"

const NONE = "none"
const NEW = "new"

export const FinishListMessage = UiSchema.TaggedEnum({
  UpdatedPaid: { value: Schema.String },
  /** `store`: the supermarket's id, "none" for the products without one. */
  UpdatedStorePaid: { store: Schema.String, value: Schema.String },
  /** "none", "new" or an expense id. */
  ChoseTarget: { choice: Schema.String },
  UpdatedNewName: { value: Schema.String },
  ClickedShowAll: {},
  SubmittedForm: {},
  SucceededFinish: {},
  FailedFinish: { error: BackendError }
})

export class FinishShoppingList extends Command.Service<FinishShoppingList>()("groceries/FinishShoppingList", {
  args: { listId: Schema.String, input: FinishInput },
  success: FinishListMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ input, listId }) =>
      backend.finishShoppingList(listId, input).pipe(
        Effect.match({
          onSuccess: () => FinishListMessage.SucceededFinish(),
          onFailure: (error) => FinishListMessage.FailedFinish({ error })
        })
      )
    )
  )
}

const AppNavigation = Router.navigable(AppRoute)

const FinishDef = Html.component({
  name: "FinishListPage",
  props: Schema.Struct({ listId: Schema.String }),
  model: Schema.Struct({
    paid: Schema.String,
    /** Amounts written per supermarket; while any is written, `paid` is their sum. */
    storePaid: Schema.Array(Schema.Struct({ store: Schema.String, value: Schema.String })),
    /** null = nothing chosen by hand: the suggested one. */
    choice: Schema.NullOr(Schema.String),
    /** null = the list's name. */
    newName: Schema.NullOr(Schema.String),
    showAll: Schema.Boolean,
    busy: Schema.Boolean,
    error: Schema.NullOr(BackendError)
  }),
  message: FinishListMessage,
  queries: {
    detail: { query: GetShoppingList, args: ({ props }) => ({ listId: props.listId }) },
    targets: { query: ListFinishTargets, args: ({ model, props }) => ({ listId: props.listId, paidCrc: parseColones(model.paid) ?? null }), debounce: "250 millis" }
  }
})
type Model = typeof FinishDef.model.Type

/** How the amount typed compares with the estimate of what is in the cart. */
export const paidHint = (paid: number | undefined, estimated: number): string =>
  paid === undefined
    ? `Estimado de lo que lleva: ${crc(estimated)}. Si lo escribe, puede anotarlo en el presupuesto.`
    : paid === estimated
    ? "Igual al estimado."
    : paid > estimated
    ? `${crc(paid - estimated)} más que el estimado.`
    : `${crc(estimated - paid)} menos que el estimado.`

const NO_STORE = "none"
const storeKey = (s: StoreTotal) => s.storeId ?? NO_STORE

/** The supermarkets with something in the cart: the receipts there are to pay. */
export const receipts = (detail: ShoppingListDetail): ReadonlyArray<StoreTotal> =>
  detail.stores.some((s) => s.storeId !== null) ? detail.stores.filter((s) => s.checkedCount > 0) : []

/** The amounts written per supermarket, for the receipts there are. */
const writtenByStore = (model: Model, detail: ShoppingListDetail) =>
  receipts(detail).flatMap((s) => {
    const paid = parseColones(model.storePaid.find((p) => p.store === storeKey(s))?.value ?? "")
    return paid === undefined ? [] : [{ storeId: s.storeId, paidCrc: paid }]
  })

/**
 * What is sent per supermarket: the amounts written; with one supermarket in the cart, the whole
 * amount is its own; otherwise nothing.
 */
export const paidByStore = (model: Model, detail: ShoppingListDetail): ReadonlyArray<{ readonly storeId: string | null; readonly paidCrc: number }> => {
  const groups = receipts(detail)
  const written = writtenByStore(model, detail)
  const paid = parseColones(model.paid)
  if (groups.length >= 2) return written
  const only = groups[0]
  return only !== undefined && only.storeId !== null && paid !== undefined ? [{ storeId: only.storeId, paidCrc: paid }] : []
}

/** What is chosen: by hand, or the suggested one (the food expense of the list's split). */
const choiceOf = (model: Model, targets: ReadonlyArray<FinishTarget>): string =>
  parseColones(model.paid) === undefined ? NONE : model.choice ?? targets.find((t) => t.isDefault)?.expenseId ?? NONE

/** The figures on screen are for the amount typed (not for the one before it, still being asked). */
const fresh = (result: AsyncResult.AsyncResult<unknown, unknown>) => AsyncResult.isSuccess(result) && !AsyncResult.isWaiting(result)

/** "plan ₡130.000 · ya anotado ₡61.850 · con esta compra ₡101.850" */
const targetDetail = (t: FinishTarget, isFresh: boolean): string =>
  [
    t.inSplit ? null : t.monthLabel,
    `plan ${crc(t.amountCrc)}`,
    t.notedCrc !== null ? `ya anotado ${crc(t.notedCrc)}` : null,
    t.notedCrc !== null && t.resultCrc !== null && isFresh ? `con esta compra ${crc(t.resultCrc)}` : null
  ].filter((x) => x !== null).join(" · ")

const canCreate = (list: ShoppingList) => list.payPeriodId !== null && !list.monthClosed

const Targets = FinishDef.fragment((h, model: Model, list: ShoppingList, targets: ReadonlyArray<FinishTarget>) => {
  const chosen = choiceOf(model, targets)
  const paid = parseColones(model.paid) ?? 0
  const pay = listPayLabel(list)
  // The likely ones first: the food of its split, or any food when it has no split.
  const likely = targets.filter((t) => t.isFood && (list.payPeriodId === null || t.inSplit))
  const shown = model.showAll ? targets : targets.filter((t) => likely.includes(t) || t.expenseId === chosen)
  const target = targets.find((t) => t.expenseId === chosen)
  const isFresh = fresh(h.queries.targets)
  const option = (key: string, label: string, detail: string) =>
    h.button.key(key).class("choice choice--detail").attr("type", "button").attr("aria-pressed", chosen === key ? "true" : "false")
      .attr("data-testid", "finish-target").disabled(model.busy).on("click", FinishListMessage.ChoseTarget({ choice: key })).children(
        h.span.class("card__title").children(label),
        h.span.class("small").children(detail)
      )
  return h.div.class("field").attr("role", "group").attr("aria-label", "¿Dónde anotarlo?").attr("data-testid", "finish-targets").children(
    h.span.class("field__label").attr("aria-hidden", "true").children("¿Dónde anotarlo?"),
    list.monthClosed && h.p.class("notice").attr("data-testid", "finish-closed").children(
      `${list.monthLabel} ya está cerrado: no se puede anotar en ese pago. Puede terminar sin anotar.`
    ),
    h.div.class("choices choices--stacked").children(
      ...shown.map((t) =>
        option(
          t.expenseId,
          `${t.name} · ${payLabel(t.slot, t.payDate)}`,
          targetDetail(t, isFresh)
        )
      ),
      canCreate(list) && option(NEW, "Un gasto nuevo", `Se agrega al ${pay ?? "pago"}.`),
      option(NONE, "No anotar", "El presupuesto no cambia.")
    ),
    target !== undefined && isFresh && target.overCrc !== null && target.overCrc > 0 &&
      h.p.class("warning finish-over").attr("role", "status").attr("data-testid", "finish-over").children(
        `Con esta compra, ${target.name} se pasa del plan por ${crc(target.overCrc)}. Se puede anotar igual.`
      ),
    !model.showAll && targets.length > shown.length &&
      h.button.class("text-link").attr("type", "button").attr("data-testid", "finish-show-all")
        .on("click", FinishListMessage.ClickedShowAll()).children("Ver otros gastos"),
    chosen === NEW && TextField(h, {
      id: "gasto-nuevo", label: "Nombre del gasto", value: model.newName ?? list.name, disabled: model.busy,
      error: (model.newName ?? list.name).trim() === "" && "Escriba el nombre del gasto.",
      onInput: (value) => FinishListMessage.UpdatedNewName({ value })
    }),
    chosen !== NONE && h.span.class("small muted").attr("data-testid", "finish-hint").children(
      chosen === NEW
        ? `Queda pagado por ${crc(paid)}, y "Quedarían" baja en esa cantidad.`
        : target === undefined
        ? ""
        : target.notedCrc === null
        ? `${target.name} queda pagado con ${crc(paid)} como monto real. El plan no cambia.`
        : `Se suma a lo que ${target.name} ya tiene anotado. El plan no cambia.`
    )
  )
})

const NAMES_SHOWN = 8

const Content = FinishDef.fragment((h, model: Model, detail: ShoppingListDetail) => {
  const list = detail.list
  const missing = detail.items.filter((i) => i.checkedAt === null)
  const targets = AsyncResult.isSuccess(h.queries.targets) ? h.queries.targets.value : []
  const paid = parseColones(model.paid)
  const chosen = choiceOf(model, targets)
  const target = targets.find((t) => t.expenseId === chosen)
  const groups = receipts(detail)
  const summed = groups.length >= 2 && model.storePaid.some((p) => p.value !== "")
  const only = groups.length === 1 && groups[0]?.storeId !== null ? groups[0] : undefined
  const names = missing.slice(0, NAMES_SHOWN).map((i) => i.name).join(", ") +
    (missing.length > NAMES_SHOWN ? ` y ${missing.length - NAMES_SHOWN} más` : "")
  return h.form.class("stack").attr("aria-label", "Terminar compra").attr("novalidate", "").on("submit", FinishListMessage.SubmittedForm()).children(
    h.section.class("card").attr("data-testid", "finish-summary").children(
      h.span.class("big-number").attr("data-testid", "finish-progress").children(`${list.checkedCount} de ${list.itemCount} en el carrito`),
      missing.length > 0 && h.p.class("finish-missing").attr("data-testid", "finish-missing").children(
        h.strong.children(missing.length === 1 ? "Queda sin comprar: " : `Quedan ${missing.length} sin comprar: `), names, "."
      ),
      list.unpricedCount > 0 && h.span.class("small muted").children(`El estimado no incluye ${unpricedText(list.unpricedCount)}.`)
    ),
    groups.length >= 2 &&
      h.div.class("field store-paid").attr("role", "group").attr("aria-label", "Pagado en cada supermercado (opcional)")
        .attr("data-testid", "store-paid").children(
          h.span.class("field__label").attr("aria-hidden", "true").children("Pagado en cada supermercado (opcional)"),
          h.span.class("small muted").children("Un monto por recibo. El total se suma solo."),
          ...groups.map((s) =>
            h.div.key(storeKey(s)).class("store-paid__row", `store--${s.storeColor ?? "none"}`).children(
              h.span.class("store-totals__swatch").attr("aria-hidden", "true"),
              TextField(h, {
                id: `pagado-${storeKey(s)}`,
                label: `${s.storeName ?? "Sin supermercado"} (₡)`,
                value: model.storePaid.find((p) => p.store === storeKey(s))?.value ?? "",
                placeholder: "0",
                inputMode: "numeric",
                disabled: model.busy,
                hint: `Estimado: ${crc(s.inCart)}`,
                onInput: (value) => FinishListMessage.UpdatedStorePaid({ store: storeKey(s), value: typedColones(value) })
              })
            )
          )
        ),
    TextField(h, {
      id: "pagado",
      label: "¿Cuánto pagó en caja? (opcional)",
      value: model.paid,
      placeholder: "0",
      inputMode: "numeric",
      big: true,
      disabled: model.busy || summed,
      hint: summed
        ? `Suma de los supermercados. ${paidHint(paid, list.inCart)}`
        : only !== undefined && paid !== undefined
        ? `${paidHint(paid, list.inCart)} Queda anotado en ${only.storeName}.`
        : paidHint(paid, list.inCart),
      onInput: (value) => FinishListMessage.UpdatedPaid({ value: typedColones(value) })
    }),
    paid !== undefined && AsyncResult.isSuccess(h.queries.targets) && Targets(h, model, list, targets),
    model.error !== null && Alert(h, errorText(model.error)),
    h.button.class("btn btn--primary btn--block").attr("type", "submit").attr("data-testid", "finish-submit")
      // Not before the figures of the chosen expense are the ones for this amount.
      .disabled(model.busy || (target !== undefined && AsyncResult.isWaiting(h.queries.targets)))
      .children(
        model.busy
          ? "Terminando…"
          : chosen === NEW
          ? "Terminar y anotar un gasto nuevo"
          : target !== undefined
          ? `Terminar y anotar en ${target.name}`
          : "Terminar compra"
      )
  )
})

export const FinishListPageNoDeps = FinishDef.make({
  init: () => ({ paid: "", storePaid: [], choice: null, newName: null, showAll: false, busy: false, error: null }),
  update: {
    UpdatedPaid: ($, { value }) =>
      $.model.storePaid.some((p) => p.value !== "") ? $.model : $.evolve({ paid: value, error: null }),
    UpdatedStorePaid: ($, { store, value }) => {
      const storePaid = [...$.model.storePaid.filter((p) => p.store !== store), { store, value }]
      const amounts = storePaid.flatMap((p) => parseColones(p.value) ?? [])
      // With nothing written per supermarket any more, the total is free to type again.
      return $.evolve({ storePaid, paid: amounts.length === 0 ? "" : colonesField(amounts.reduce((a, b) => a + b, 0)), error: null })
    },
    ChoseTarget: ($, { choice }) => $.evolve({ choice, error: null }),
    UpdatedNewName: ($, { value }) => $.evolve({ newName: value, error: null }),
    ClickedShowAll: ($) => $.evolve({ showAll: true }),
    SubmittedForm: ($) => {
      const { detail, targets } = $.queries
      // The targets decide what is suggested: nothing is sent before they are on screen.
      if ($.model.busy || !AsyncResult.isSuccess(detail) || AsyncResult.isInitial(targets)) return $.model
      const list = detail.value.list
      const choice = choiceOf($.model, AsyncResult.isSuccess(targets) ? targets.value : [])
      const name = ($.model.newName ?? list.name).trim()
      if (choice === NEW && (name === "" || list.payPeriodId === null)) return $.model
      const byStore = paidByStore($.model, detail.value)
      const split = receipts(detail.value).length >= 2 && byStore.length > 0
      return $.evolve({ busy: true, error: null }).run(
        FinishShoppingList.make({
          listId: $.props.listId,
          input: {
            paidCrc: split ? byStore.reduce((sum, p) => sum + p.paidCrc, 0) : parseColones($.model.paid) ?? null,
            expenseId: choice === NONE || choice === NEW ? null : choice,
            newExpense: choice === NEW && list.payPeriodId !== null ? { name, payPeriodId: list.payPeriodId } : null,
            ...(byStore.length > 0 ? { paidByStore: byStore } : {})
          }
        })
      )
    },
    // To the finished list, which says it is done. Replace: the back gesture must not return here.
    SucceededFinish: ($) =>
      $.evolve({ busy: false }).run(AppNavigation.ShoppingList.replace({ params: { listId: $.props.listId } }).pipe(Command.asNoop)),
    FailedFinish: ($, { error }) => $.evolve({ busy: false, error })
  },
  head: () => [Head.title("Terminar compra")],
  view: (h, model) =>
    Page(h, "Terminar compra").children(
      PageHeader(h, {
        title: "Terminar compra",
        eyebrow: AsyncResult.isSuccess(h.queries.detail) ? h.queries.detail.value.list.name : "Súper"
      }).children(TextLink(h, listHref(h.props.listId)).children("Volver")),
      AsyncResult.match(h.queries.detail, {
        onInitial: () => Loading(h),
        onFailure: (result) => {
          const error = failureOf(result)
          return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar la lista.")
        },
        onSuccess: ({ value }) =>
          value.list.state === "open" || model.busy
            ? Content(h, model, value)
            : h.section.class("card").attr("data-testid", "already-finished").children(
              h.span.class("card__title").children(value.list.state === "finished" ? "Esta compra ya se terminó." : "Esta lista está eliminada."),
              h.a.class("btn btn--outline").attr("href", listHref(value.list.id)).children("Ver la lista")
            )
      })
    )
})

export const FinishListPage = FinishListPageNoDeps.pipe(
  Component.provide([GetShoppingList.layer, ListFinishTargets.layer, FinishShoppingList.layer])
)
