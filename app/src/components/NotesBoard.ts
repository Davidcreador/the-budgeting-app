// The notes board: a month's notes (Mes) or a shopping trip's notes (Súper), each one shown as
// a paper note. One component for both places; the scope says which board it is.
//
//   - "+ Nueva nota" is a blank (dashed) note that opens the note editor (pages/notas/NotePage).
//     With no notes it is the whole empty state.
//   - Each note: its colour, a strip of tape, a slight static tilt, the text (long ones are
//     clamped with "ver más"; the editor shows all of it), who wrote it and when, and a round
//     "Lista" button. Tapping the note opens it in the editor.
//   - A "lista" (done) note stays where it is, but lies flat, loses its colour and carries a
//     "Lista" stamp with who marked it. (Not by crossing the text out: crossed-out text means
//     "old value" in this app.)
//   - Locked (closed month, finished trip) or offline: readable, no buttons, a short notice.
// Everything shown comes from the database (month_notes / trip_notes, note_board_info).
import { Backend } from "#backend/Backend"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { whenShort } from "#domain/Format"
import { isFreshNote, isLongNote, type Note, type NoteBoard, NoteScope } from "#domain/Notes"
import { GetNoteBoard } from "#queries/NoteQueries"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { AppRoute } from "../routes.ts"
import { Alert, CheckIcon, Loading, PlusIcon } from "./Ui.ts"

export const NotesBoardMessage = UiSchema.TaggedEnum({
  ClickedDone: { noteId: Schema.String, done: Schema.Boolean },
  SucceededDone: { noteId: Schema.String },
  FailedDone: { noteId: Schema.String, error: BackendError },
  ChangedConnection: { online: Schema.Boolean }
})

/** "Lista" / "Reabrir" from the board. Queued per note so quick double taps apply in order. */
export class ToggleNoteDone extends Command.Service<ToggleNoteDone>()("notes/ToggleNoteDone", {
  args: { noteId: Schema.String, done: Schema.Boolean },
  success: NotesBoardMessage,
  mode: "queue",
  group: ["noteId"]
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ done, noteId }) =>
      backend.setNoteDone(noteId, done).pipe(
        Effect.match({
          onSuccess: () => NotesBoardMessage.SucceededDone({ noteId }),
          onFailure: (error) => NotesBoardMessage.FailedDone({ noteId, error })
        })
      )
    )
  )
}

const NotesBoardModel = Schema.Struct({
  /** The last refused "Lista", shown above the board. */
  error: Schema.NullOr(BackendError),
  /** Supabase mode without network: read only. */
  offline: Schema.Boolean
})
type NotesBoardModel = typeof NotesBoardModel.Type

const NotesBoardDef = Html.component({
  name: "NotesBoard",
  props: Schema.Struct({
    scope: NoteScope,
    /** "Notas del mes" / "Notas de esta compra". */
    title: Schema.String
  }),
  model: NotesBoardModel,
  message: NotesBoardMessage,
  queries: {
    board: { query: GetNoteBoard, args: ({ props }) => ({ scope: props.scope }) }
  }
})

/** Where a note of this board opens, and where a new one is written. */
export const noteHref = (scope: NoteScope, noteId: string): string =>
  scope.kind === "month"
    ? AppRoute.MonthNote.href({ params: { monthId: scope.monthId, noteId } })
    : AppRoute.GroceryNote.href({ params: { noteId } })
export const newNoteHref = (scope: NoteScope): string =>
  scope.kind === "month" ? AppRoute.MonthNoteNew.href({ params: { monthId: scope.monthId } }) : AppRoute.GroceryNoteNew.href()

/** "Pagar el marchamo antes del…" for labels. */
const excerpt = (body: string) => {
  const t = body.replace(/\s+/g, " ").trim()
  return t.length > 40 ? `${t.slice(0, 39).trimEnd()}…` : t
}

const countLine = (board: NoteBoard): string => {
  const parts = [
    board.openCount > 0 ? `${board.openCount} ${board.openCount === 1 ? "pendiente" : "pendientes"}` : undefined,
    board.doneCount > 0 ? `${board.doneCount} ${board.doneCount === 1 ? "lista" : "listas"}` : undefined
  ].filter((x) => x !== undefined)
  return parts.join(" · ")
}

const lockedText = (scope: NoteScope, offline: boolean) =>
  offline
    ? "Sin conexión: las notas se pueden leer, pero no cambiar."
    : scope.kind === "month"
    ? "Mes cerrado: las notas se pueden leer, pero no cambiar."
    : "Compra terminada: sus notas ya no se pueden cambiar."

/** One paper note. */
const NoteCard = NotesBoardDef.fragment((h, note: Note, readOnly: boolean, now: number) => {
  const done = note.doneAt !== null
  const busy = h.isRunning(ToggleNoteDone, { noteId: note.id })
  const long = isLongNote(note.body)
  const by = note.createdByName ?? "Alguien"
  return h.li.key(note.id).class("notes-board__item").children(
    h.article.class(
      "note",
      `note--${note.color}`,
      `tilt-${note.sortOrder % 4}`,
      done && "is-done",
      isFreshNote(note, now) && "note--fresh",
      done && note.doneAt !== null && Date.parse(note.doneAt) > now - 30_000 && "note--just-done"
    ).attr("data-testid", "note-card").attr("data-note-id", note.id).attr("data-color", note.color)
      .attr("data-done", done ? "true" : "false").children(
        h.span.class("note__tape").attr("aria-hidden", "true"),
        done &&
          h.span.class("note__stamp").attr("data-testid", "note-stamp").children(
            CheckIcon(h),
            note.doneByName !== null ? `Lista · ${note.doneByName}` : "Lista"
          ),
        h.a.class("note__open").attr("href", noteHref(h.props.scope, note.id)).attr("data-testid", "note-open").children(
          h.span.class("note__body", long && "is-long").attr("data-testid", "note-body").children(note.body),
          long && h.span.class("note__more").attr("data-testid", "note-more").children("ver más")
        ),
        h.div.class("note__foot").children(
          h.span.class("note__who").attr("data-testid", "note-author").children(
            h.strong.children(by),
            h.span.children(whenShort(note.createdAt))
          ),
          readOnly
            ? h.span.attr("hidden", "")
            : h.button.class("note__check").attr("type", "button")
              .attr("aria-pressed", done ? "true" : "false")
              .attr("aria-label", `Lista: ${excerpt(note.body)}`)
              .attr("aria-busy", busy ? "true" : undefined)
              .attr("data-testid", "note-done")
              .disabled(busy)
              .on("click", NotesBoardMessage.ClickedDone({ noteId: note.id, done: !done }))
              .children(h.span.class("note__circle").children(done && CheckIcon(h)))
        )
      )
  )
})

const Board = NotesBoardDef.fragment((h, model: NotesBoardModel, board: NoteBoard) => {
  const readOnly = board.locked || model.offline
  const now = Date.now()
  const titleId = `notes-title-${h.props.scope.kind}`
  const empty = board.notes.length === 0
  return h.section.class("notes-board").attr("aria-labelledby", titleId).attr("data-testid", "notes-board")
    .attr("data-scope", h.props.scope.kind).children(
      h.div.class("notes-board__head").children(
        h.h2.class("section-title").attr("id", titleId).children(h.props.title),
        !empty && h.span.class("small muted").attr("data-testid", "notes-count").children(countLine(board))
      ),
      readOnly && h.p.class("notice").attr("role", "status").attr("data-testid", "notes-locked").children(lockedText(h.props.scope, model.offline)),
      model.error !== null && Alert(h, errorText(model.error)),
      h.div.class("notes-board__surface").children(
        empty && readOnly
          ? h.p.class("notes-board__none muted").attr("data-testid", "notes-empty").children("Sin notas.")
          : h.ul.class("notes-board__grid", empty && "is-empty").attr("role", "list").children(
            !readOnly &&
              h.li.key("new").class("notes-board__item", empty && "notes-board__item--wide").children(
                h.a.class("note note--blank").attr("href", newNoteHref(h.props.scope))
                  .attr("data-testid", empty ? "notes-empty" : "note-new").children(
                    h.span.class("note--blank__plus").children(PlusIcon(h)),
                    h.span.class("note--blank__title").children("Nueva nota"),
                    empty &&
                      h.span.class("note--blank__hint").children(
                        h.props.scope.kind === "month"
                          ? "Todavía no hay notas este mes. Un recordatorio, algo que hablar, una idea: cada nota va aparte."
                          : "Todavía no hay notas para esta compra. Algo que no está en la lista, una oferta, un encargo."
                      )
                  )
              ),
            ...board.notes.map((note) => NoteCard(h, note, readOnly, now))
          )
      )
    )
})

export const NotesBoardNoDeps = NotesBoardDef.make({
  init: () => ({ error: null, offline: false }),
  update: {
    ClickedDone: ($, { done, noteId }) => $.evolve({ error: null }).run(ToggleNoteDone.make({ noteId, done })),
    SucceededDone: ($) => $.model,
    FailedDone: ($, { error }) => $.evolve({ error }),
    ChangedConnection: ($, { online }) => $.evolve({ offline: !online })
  },
  subscriptions: () => [
    Subscription.make(
      "connection",
      Stream.unwrap(Backend.useSync((backend) => backend.connection)).pipe(
        Stream.map((c) => NotesBoardMessage.ChangedConnection({ online: c.online }))
      )
    )
  ],
  view: (h, model) =>
    h.div.class("notes-board-wrap").children(
      AsyncResult.match(h.queries.board, {
        onInitial: () => Loading(h, "Cargando notas…"),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudieron cargar las notas.")
        },
        onSuccess: ({ value }) => Board(h, model, value)
      })
    )
})

export const NotesBoard = NotesBoardNoDeps.pipe(Component.provide([GetNoteBoard.layer, ToggleNoteDone.layer]))
