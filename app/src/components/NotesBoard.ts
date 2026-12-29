// The notes board: a month's notes (Mes) or a shopping trip's notes (Súper), each one shown as
// a paper note. One component for both places; the scope says which board it is.
//
//   - The header row: the title, "n pendientes · n listas" and a small "+ Nueva nota" link-button
//     that opens the note editor (pages/notas/NotePage). With no notes, the board is only a
//     short dashed "Nueva nota" line instead (the empty state).
//   - Each note: its colour, a strip of tape, a barely-there static tilt, the text (long ones are
//     clamped with "ver más"; the editor shows all of it), who wrote it and when, and a round
//     "Lista" button. Tapping the note opens it in the editor.
//   - A "lista" (done) note lies flat, loses its colour and carries a small "Lista" stamp with
//     who marked it (not crossed out: crossed-out text means "old value" in this app). Done
//     notes come after the open ones; past two they fold behind "Ver listas (n)" (a button with
//     aria-expanded, closed at first).
//   - Locked (closed month, finished trip) or offline: readable, no buttons, a short notice.
// Everything shown comes from the database, in its order: month_notes / trip_notes (open first,
// then done; `folded`), note_board_info (the counts). The board neither sorts nor counts.
import { Backend } from "#backend/Backend"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { whenShort } from "#domain/Format"
import { doneStamp, doneWords, isLongNote, type Note, type NoteBoard, NoteScope } from "#domain/Notes"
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
  ChangedConnection: { online: Schema.Boolean },
  ToggledFolded: {}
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
  offline: Schema.Boolean,
  /** "Ver listas (n)" opened. */
  showFolded: Schema.Boolean
})
type NotesBoardModel = typeof NotesBoardModel.Type

const NotesBoardDef = Html.component({
  name: "NotesBoard",
  props: Schema.Struct({
    scope: NoteScope,
    /** "Notas del mes" / "Notas de esta lista". */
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
  scope.kind === "month" ? AppRoute.MonthNoteNew.href({ params: { monthId: scope.monthId } }) : AppRoute.GroceryNoteNew.href({ params: { listId: scope.tripId } })

/** "Pagar el marchamo antes del…" for labels. */
const excerpt = (body: string) => {
  const t = body.replace(/\s+/g, " ").trim()
  return t.length > 40 ? `${t.slice(0, 39).trimEnd()}…` : t
}

const countLine = (board: NoteBoard, kind: NoteScope["kind"]): string => {
  const [one, many] = doneWords(kind)
  const parts = [
    board.openCount > 0 ? `${board.openCount} ${board.openCount === 1 ? "pendiente" : "pendientes"}` : undefined,
    board.doneCount > 0 ? `${board.doneCount} ${board.doneCount === 1 ? one : many}` : undefined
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
const NoteCard = NotesBoardDef.fragment((h, note: Note, readOnly: boolean) => {
  const done = note.doneAt !== null
  const busy = h.isRunning(ToggleNoteDone, { noteId: note.id })
  const long = isLongNote(note.body)
  const by = note.createdByName ?? "Alguien"
  return h.li.key(note.id).class("notes-board__item").children(
    h.article.class(
      "note",
      `note--${note.color}`,
      `tilt-${note.sortOrder % 4}`,
      done && "is-done"
    ).attr("data-testid", "note-card").attr("data-note-id", note.id).attr("data-color", note.color)
      .attr("data-done", done ? "true" : "false").children(
        h.span.class("note__tape").attr("aria-hidden", "true"),
        done &&
          h.span.class("note__stamp").attr("data-testid", "note-stamp").children(
            CheckIcon(h),
            doneStamp(note)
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
              .attr("aria-label", `${doneWords(h.props.scope.kind)[2]}: ${excerpt(note.body)}`)
              .attr("aria-busy", busy ? "true" : undefined)
              .attr("data-testid", "note-done")
              .disabled(busy)
              .on("click", NotesBoardMessage.ClickedDone({ noteId: note.id, done: !done }))
              .children(h.span.class("note__circle").children(done && CheckIcon(h)))
        )
      )
  )
})

const Grid = NotesBoardDef.fragment((h, notes: ReadonlyArray<Note>, readOnly: boolean, id?: string) =>
  h.ul.class("notes-board__grid").attr("role", "list").attr("id", id).children(
    ...notes.map((note) => NoteCard(h, note, readOnly))
  ))

const Board = NotesBoardDef.fragment((h, model: NotesBoardModel, board: NoteBoard) => {
  const readOnly = board.locked || model.offline
  const kind = h.props.scope.kind
  const titleId = `notes-title-${kind}`
  const foldedId = `notes-folded-${kind}`
  const empty = board.notes.length === 0
  // The database's order and folding (month_notes / trip_notes): shown as they come.
  const shown = board.notes.filter((n) => !n.folded)
  const folded = board.notes.filter((n) => n.folded)
  // A finished shopping list that never had notes: nothing to read and nothing to add.
  if (empty && board.locked && kind === "trip") return h.section.attr("hidden", "")
  return h.section.class("notes-board").attr("aria-labelledby", titleId).attr("data-testid", "notes-board")
    .attr("data-scope", kind).children(
      h.div.class("notes-board__head").children(
        h.div.class("notes-board__title").children(
          h.h2.class("section-title").attr("id", titleId).children(h.props.title),
          !empty && h.span.class("small muted").attr("data-testid", "notes-count").children(countLine(board, kind))
        ),
        !empty && !readOnly &&
          h.a.class("pill-link notes-board__new").attr("href", newNoteHref(h.props.scope)).attr("data-testid", "note-new")
            .children(PlusIcon(h), "Nueva nota")
      ),
      readOnly && h.p.class("notice").attr("role", "status").attr("data-testid", "notes-locked").children(lockedText(h.props.scope, model.offline)),
      model.error !== null && Alert(h, errorText(model.error)),
      empty
        ? readOnly
          ? h.p.class("notes-board__none muted").attr("data-testid", "notes-empty").children("Sin notas.")
          // The empty state: one short dashed line inviting the first note.
          : h.a.class("notes-board__empty").attr("href", newNoteHref(h.props.scope)).attr("data-testid", "notes-empty").children(
            h.span.class("notes-board__plus").children(PlusIcon(h)),
            h.span.class("notes-board__empty-text").children(
              h.strong.children("Nueva nota"),
              h.span.class("muted").children(
                kind === "month" ? "Todavía no hay notas este mes." : "Todavía no hay notas para esta lista."
              )
            )
          )
        : shown.length > 0 && Grid(h, shown, readOnly),
      folded.length > 0 &&
        h.button.class("btn btn--chip disclosure notes-board__fold").attr("type", "button")
          .attr("aria-expanded", model.showFolded ? "true" : "false")
          .attr("aria-controls", foldedId)
          .attr("data-testid", "notes-folded-toggle")
          .on("click", NotesBoardMessage.ToggledFolded())
          .children(model.showFolded ? `Ocultar ${doneWords(kind)[1]}` : `Ver ${doneWords(kind)[1]} (${board.doneCount})`),
      folded.length > 0 &&
        (model.showFolded ? Grid(h, folded, readOnly, foldedId) : h.div.attr("id", foldedId).attr("hidden", ""))
    )
})

export const NotesBoardNoDeps = NotesBoardDef.make({
  init: () => ({ error: null, offline: false, showFolded: false }),
  update: {
    ClickedDone: ($, { done, noteId }) => $.evolve({ error: null }).run(ToggleNoteDone.make({ noteId, done })),
    SucceededDone: ($) => $.model,
    FailedDone: ($, { error }) => $.evolve({ error }),
    ChangedConnection: ($, { online }) => $.evolve({ offline: !online }),
    ToggledFolded: ($) => $.evolve({ showFolded: !$.model.showFolded })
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
