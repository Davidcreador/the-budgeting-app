// "Historial" (#/mes/:monthId/historial?filtro=&cambio=): every change of the month, newest
// first, grouped by day in Costa Rica time. Each entry: kind (Agregado / Cambio / Eliminado /
// Restaurado / Mes creado / Mes cerrado / Mes reabierto / Deshecho), who, time, the row, and the
// changed fields as old (crossed out) → new. Filter chips: Todo, Agregados, Cambios, Eliminados,
// Notas. "Notas" shows every change of the month's notes; the others list only what the database
// marks `in_overview` (a note whose colour alone changed is recorded, but is not news).
//
// "Deshacer" / "Restaurar" call the database's undo_change; the outcome ("Deshecho" /
// "Restaurado") or the refusal reason shows next to the entry, and the undo appears as its
// own entry. No button where the database would refuse anyway (see HistoryText.undoLabel).
// An undone change links to the undo, and the undo to the change (?cambio=<id>).
import { Backend } from "#backend/Backend"
import { BackendError, type HistoryEntry, type MonthView } from "#domain/Budget"
import { errorText, undoErrorText } from "#domain/Errors"
import { dayMonth, time } from "#domain/Format"
import {
  dayHeading,
  entryDay,
  type HistoryCategory,
  type HistoryItem,
  historyItems,
  undoLabel
} from "#domain/HistoryText"
import { GetMonthHistory, GetMonthView } from "#queries/BudgetQueries"
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { ChangeLineView, UndoControlView } from "#components/ChangeList"
import { Alert, Loading, Page, PageHeader, TextLink } from "#components/Ui"
import { AppRoute, HistoryFilter } from "../../../routes.ts"

const Filter = Schema.Literals(["todo", "agregados", "cambios", "eliminados", "notas"])
type Filter = typeof Filter.Type

const FILTERS: ReadonlyArray<{ readonly id: Filter; readonly label: string }> = [
  { id: "todo", label: "Todo" },
  { id: "agregados", label: "Agregados" },
  { id: "cambios", label: "Cambios" },
  { id: "eliminados", label: "Eliminados" },
  { id: "notas", label: "Notas" }
]

export const HistoryMessage = UiSchema.TaggedEnum({
  PickedFilter: { filter: Filter },
  ClickedUndo: { changeId: Schema.Number, label: Schema.String },
  SucceededUndo: { changeId: Schema.Number, label: Schema.String },
  FailedUndo: { changeId: Schema.Number, error: BackendError }
})

/** undo_change for one entry. Grouped per change, so two entries can be undone independently. */
export class UndoFromHistory extends Command.Service<UndoFromHistory>()("budget/UndoFromHistory", {
  args: { changeId: Schema.Number, label: Schema.String },
  success: HistoryMessage,
  group: ["changeId"]
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ changeId, label }) =>
      backend.undoChange(changeId).pipe(
        Effect.match({
          onSuccess: () => HistoryMessage.SucceededUndo({ changeId, label }),
          onFailure: (error) => HistoryMessage.FailedUndo({ changeId, error })
        })
      )
    )
  )
}

const HistoryModel = Schema.Struct({
  filter: Filter,
  /** Entries undone from this screen: changeId -> "Deshecho" / "Restaurado". */
  done: Schema.Array(Schema.Struct({ changeId: Schema.Number, label: Schema.String })),
  errors: Schema.Array(Schema.Struct({ changeId: Schema.Number, error: BackendError }))
})
type HistoryModel = typeof HistoryModel.Type

const HistoryDef = Html.component({
  name: "HistoryPage",
  props: Schema.Struct({
    monthId: Schema.String,
    filter: Schema.NullOr(HistoryFilter),
    /** Show only this change and the undo linked to it. */
    changeId: Schema.NullOr(Schema.Number)
  }),
  model: HistoryModel,
  message: HistoryMessage,
  queries: {
    view: { query: GetMonthView, args: ({ props }) => ({ monthId: props.monthId }) },
    history: { query: GetMonthHistory, args: ({ props }) => ({ monthId: props.monthId }) }
  }
})

const historyHref = (monthId: string, search: { filtro?: HistoryFilter; cambio?: string } = {}) =>
  AppRoute.MonthHistory.href({ params: { monthId }, search })

const byId = (entries: ReadonlyArray<HistoryEntry>, id: number | null) =>
  id === null ? undefined : entries.find((e) => e.id === id)

const who = (e: HistoryEntry) => e.changedByName ?? "Alguien"

const EntryView = HistoryDef.fragment((
  h,
  model: HistoryModel,
  item: HistoryItem,
  all: ReadonlyArray<HistoryEntry>,
  closed: boolean,
  selected: boolean
) => {
  const e = item.entry
  const label = undoLabel(e, closed)
  const done = model.done.find((d) => d.changeId === e.id)?.label ?? null
  const error = model.errors.find((x) => x.changeId === e.id)?.error ?? null
  const undoneBy = byId(all, e.undoneBy)
  const undid = byId(all, e.undoOf)
  return h.li.key(String(e.id)).class("timeline__entry", selected && "is-selected")
    .attr("data-testid", "history-entry").attr("data-change-id", String(e.id)).attr("data-kind", item.kind)
    .children(
      h.span.class("timeline__rail").attr("aria-hidden", "true").children(
        h.span.class("timeline__dot", `timeline__dot--${item.tone}`),
        h.span.class("timeline__line")
      ),
      h.div.class("timeline__body").children(
        h.span.class("timeline__meta").attr("data-testid", "entry-meta").children(
          `${item.kind} · ${who(e)} · ${time(e.changedAt)}`
        ),
        h.span.class("timeline__title").attr("data-testid", "entry-title").children(item.title),
        ...item.lines.map((line) => ChangeLineView(h, line)),
        item.detail !== undefined && h.span.class("small muted").children(item.detail),
        // An undone change: say so and link to the undo.
        e.undoneBy !== null &&
          h.span.class("timeline__undone").attr("data-testid", "entry-undone").children(
            undoneBy !== undefined
              ? `${undoneBy.action === "restored" ? "Restaurado" : "Deshecho"} por ${who(undoneBy)} · ${time(undoneBy.changedAt)} · `
              : "Deshecho · ",
            h.a.attr("href", historyHref(h.props.monthId, { cambio: String(e.undoneBy) })).children("Ver")
          ),
        // An undo: link to the change it undid.
        e.undoOf !== null &&
          h.span.class("small muted").attr("data-testid", "entry-undo-of").children(
            undid !== undefined
              ? `Deshace el cambio de ${who(undid)} · ${time(undid.changedAt)} · `
              : "Deshace un cambio anterior · ",
            h.a.attr("href", historyHref(h.props.monthId, { cambio: String(e.undoOf) })).children("Ver el cambio")
          ),
        UndoControlView(h, label === null ? null : {
          label,
          target: e.rowName ?? item.title,
          onClick: HistoryMessage.ClickedUndo({ changeId: e.id, label: label === "Restaurar" ? "Restaurado" : "Deshecho" }),
          busy: h.isRunning(UndoFromHistory, { changeId: e.id }),
          done,
          error: error !== null ? undoErrorText(error) : null
        }),
        // Refused after the button was hidden (e.g. the list refreshed): still show why.
        label === null && error !== null &&
          h.span.class("undo__error").attr("role", "alert").attr("data-testid", "undo-error").children(undoErrorText(error)),
        label === null && done !== null && h.span.class("saved").attr("role", "status").attr("data-testid", "undo-done").children(done)
      )
    )
})

const Timeline = HistoryDef.fragment((h, model: HistoryModel, view: MonthView, entries: ReadonlyArray<HistoryEntry>) => {
  const closed = view.summary.closedAt !== null
  const payPeriodLabel = (id: string) => {
    const p = view.payPeriods.find((x) => x.id === id)
    return p === undefined ? undefined : dayMonth(p.payDate)
  }
  const all = historyItems(entries, { payPeriodLabel })
  const focus = byId(entries, h.props.changeId)
  const focusIds = focus === undefined
    ? null
    : new Set([focus.id, focus.undoOf, focus.undoneBy].filter((x): x is number => x !== null))
  const items = focusIds !== null
    ? all.filter((i) => focusIds.has(i.entry.id))
    : model.filter === "notas"
    ? all.filter((i) => i.entry.tableName === "notes")
    : all.filter((i) => i.entry.inOverview && (model.filter === "todo" || i.category === (model.filter as HistoryCategory)))
  if (items.length === 0) {
    return h.p.class("card muted").attr("data-testid", "history-empty").children(
      entries.length === 0
        ? "Sin cambios todavía."
        : model.filter === "eliminados"
        ? "No hay nada eliminado en este mes."
        : model.filter === "notas"
        ? "Las notas de este mes no tienen cambios."
        : "No hay cambios de este tipo."
    )
  }
  const days: Array<{ day: string; items: Array<HistoryItem> }> = []
  for (const item of items) {
    const day = entryDay(item.entry)
    const last = days[days.length - 1]
    if (last !== undefined && last.day === day) last.items.push(item)
    else days.push({ day, items: [item] })
  }
  return h.div.class("stack stack--tight").attr("data-testid", "history-list").children(
    ...days.map((d) =>
      h.section.key(d.day).class("timeline-day").attr("aria-labelledby", `day-${d.day}`).children(
        h.h2.class("timeline-day__title").attr("id", `day-${d.day}`).attr("data-testid", "history-day")
          .children(dayHeading(d.items[0]!.entry.changedAt)),
        h.ul.class("timeline").attr("role", "list").children(
          ...d.items.map((item) => EntryView(h, model, item, entries, closed, focus?.id === item.entry.id))
        )
      )
    )
  )
})

const Content = HistoryDef.fragment((h, model: HistoryModel, view: MonthView) => {
  const closed = view.summary.closedAt !== null
  return h.div.class("stack").children(
    PageHeader(h, { title: "Historial", eyebrow: view.summary.label }).children(
      TextLink(h, AppRoute.Month.href({ params: { monthId: h.props.monthId } })).children("Volver")
    ),
    closed &&
      h.p.class("notice").attr("role", "status").attr("data-testid", "closed-notice")
        .children("Mes cerrado: para deshacer o restaurar algo, primero reabra el mes."),
    h.props.changeId !== null
      ? h.p.class("notice").attr("data-testid", "focus-notice").children(
        "Mostrando un cambio y lo que lo deshizo. ",
        h.a.attr("href", historyHref(h.props.monthId)).children("Ver todo")
      )
      : h.div.class("chips").attr("role", "group").attr("aria-label", "Filtrar cambios").attr("data-testid", "history-filters")
        .children(
          ...FILTERS.map((f) =>
            h.button.key(f.id).class("btn btn--chip").attr("type", "button")
              .attr("aria-pressed", model.filter === f.id ? "true" : "false")
              .on("click", HistoryMessage.PickedFilter({ filter: f.id })).children(f.label)
          )
        ),
    AsyncResult.match(h.queries.history, {
      onInitial: () => Loading(h, "Cargando historial…"),
      onFailure: ({ cause }) => {
        const error = cause.reasons.find((r) => r._tag === "Fail")?.error
        return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar el historial.")
      },
      onSuccess: ({ value }) => Timeline(h, model, view, value)
    }),
    h.p.class("small muted center").children("Nada se borra: cada cambio queda guardado con quién y cuándo.")
  )
})

export const HistoryPageNoDeps = HistoryDef.make({
  init: ($) => ({ filter: $.props.filter ?? "todo", done: [], errors: [] }),
  update: {
    PickedFilter: ($, { filter }) => $.evolve({ filter }),
    ClickedUndo: ($, { changeId, label }) =>
      $.evolve({ errors: (xs) => xs.filter((x) => x.changeId !== changeId) })
        .run(UndoFromHistory.make({ changeId, label })),
    SucceededUndo: ($, { changeId, label }) => $.evolve({ done: (xs) => [...xs, { changeId, label }] }),
    FailedUndo: ($, { changeId, error }) => $.evolve({ errors: (xs) => [...xs, { changeId, error }] })
  },
  head: ({ queries }) => [
    Head.title(AsyncResult.isSuccess(queries.view) ? `Historial · ${queries.view.value.summary.label}` : "Historial")
  ],
  view: (h, model) =>
    Page(h, "Historial").attr("aria-busy", AsyncResult.isWaiting(h.queries.history) ? "true" : undefined).children(
      AsyncResult.match(h.queries.view, {
        onInitial: () => Loading(h, "Cargando historial…"),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar el mes.")
        },
        onSuccess: ({ value }) => Content(h, model, value)
      })
    )
})

export const HistoryPage = HistoryPageNoDeps.pipe(
  Component.provide([GetMonthView.layer, GetMonthHistory.layer, UndoFromHistory.layer])
)
