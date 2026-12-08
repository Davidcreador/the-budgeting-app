// One note, in the editor: a new one (#/mes/:monthId/notas/nueva, #/super/notas/nueva) or an
// existing one (#/mes/:monthId/notas/:noteId, #/super/notas/:noteId). The same screen for the
// month's notes and the trip's notes.
//
// The editor is itself a paper note: the text is written on it, the colour swatches under it
// repaint it, "Guardar" keeps it and goes back to the board. An existing note also has
// "Marcar como lista" / "Reabrir", "Eliminar nota" (in-page confirmation, soft delete) and
// "Cambios de esta nota" (its own history, folded behind "Ver cambios (n)"; Deshacer on text,
// colour and lista changes, Restaurar on a delete, nothing on the note's creation: deleting the
// note is how it goes away). A deleted note says so and offers "Restaurar". Closed month /
// finished trip / offline: readable, nothing to press.
import { Backend } from "#backend/Backend"
import { BackendError, type HistoryEntry } from "#domain/Budget"
import { errorText, undoErrorText } from "#domain/Errors"
import { whenShort } from "#domain/Format"
import { changeByline, noteChangeText, undoLabel } from "#domain/HistoryText"
import {
  NOTE_COLORS,
  NOTE_MAX_LENGTH,
  Note,
  NoteColor,
  NoteScope,
  noteBody,
  noteBodyError,
  noteColorName
} from "#domain/Notes"
import { GetGroceryTrip } from "#queries/GroceryQueries"
import { GetNote, GetNoteBoard, GetNoteHistory } from "#queries/NoteQueries"
import { Command, Component, Head, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { ChangeList } from "#components/ChangeList"
import { Alert, CheckIcon, ClosedNotice, FieldError, Loading, Page, PageHeader, TextLink } from "#components/Ui"
import { AppRoute } from "../../routes.ts"
import { Leave } from "../../pwa/back.ts"

export const NoteMessage = UiSchema.TaggedEnum({
  LoadedNote: { note: Note },
  LoadedDefaultColor: { color: NoteColor },
  LoadedTrip: { tripId: Schema.String },
  UpdatedBody: { value: Schema.String },
  PickedColor: { color: NoteColor },
  SubmittedForm: {},
  SucceededSave: {},
  FailedSave: { error: BackendError },
  ClickedDone: { done: Schema.Boolean },
  SucceededDone: {},
  FailedDone: { error: BackendError },
  ClickedDelete: {},
  ClickedCancelDelete: {},
  ClickedConfirmDelete: {},
  SucceededDelete: {},
  FailedDelete: { error: BackendError },
  ClickedRestore: {},
  SucceededRestore: {},
  FailedRestore: { error: BackendError },
  ToggledChanges: {},
  ClickedUndo: { changeId: Schema.Number, label: Schema.String },
  SucceededUndo: { changeId: Schema.Number, label: Schema.String },
  FailedUndo: { changeId: Schema.Number, error: BackendError },
  ChangedConnection: { online: Schema.Boolean }
})

/** Adds the note (noteId null) or saves its text and colour. */
export class SaveNote extends Command.Service<SaveNote>()("notes/SaveNote", {
  args: { noteId: Schema.NullOr(Schema.String), scope: Schema.NullOr(NoteScope), body: Schema.String, color: NoteColor },
  success: NoteMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ body, color, noteId, scope }) =>
      (noteId !== null
        ? backend.updateNote(noteId, { body, color })
        : scope !== null
        ? Effect.asVoid(backend.addNote(scope, { body, color }))
        : Effect.fail(new BackendError({ reason: "not_found", message: "no board for the new note" }))).pipe(
          Effect.match({
            onSuccess: () => NoteMessage.SucceededSave(),
            onFailure: (error) => NoteMessage.FailedSave({ error })
          })
        )
    )
  )
}

export class SetNoteDone extends Command.Service<SetNoteDone>()("notes/SetNoteDone", {
  args: { noteId: Schema.String, done: Schema.Boolean },
  success: NoteMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ done, noteId }) =>
      backend.setNoteDone(noteId, done).pipe(
        Effect.match({
          onSuccess: () => NoteMessage.SucceededDone(),
          onFailure: (error) => NoteMessage.FailedDone({ error })
        })
      )
    )
  )
}

export class DeleteNote extends Command.Service<DeleteNote>()("notes/DeleteNote", {
  args: { noteId: Schema.String },
  success: NoteMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ noteId }) =>
      backend.deleteNote(noteId).pipe(
        Effect.match({
          onSuccess: () => NoteMessage.SucceededDelete(),
          onFailure: (error) => NoteMessage.FailedDelete({ error })
        })
      )
    )
  )
}

export class RestoreNote extends Command.Service<RestoreNote>()("notes/RestoreNote", {
  args: { noteId: Schema.String },
  success: NoteMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ noteId }) =>
      backend.restoreNote(noteId).pipe(
        Effect.match({
          onSuccess: () => NoteMessage.SucceededRestore(),
          onFailure: (error) => NoteMessage.FailedRestore({ error })
        })
      )
    )
  )
}

/** "Deshacer" / "Restaurar" from "Cambios de esta nota". */
export class UndoNoteChange extends Command.Service<UndoNoteChange>()("notes/UndoNoteChange", {
  args: { changeId: Schema.Number, label: Schema.String },
  success: NoteMessage,
  group: ["changeId"]
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ changeId, label }) =>
      backend.undoChange(changeId).pipe(
        Effect.match({
          onSuccess: () => NoteMessage.SucceededUndo({ changeId, label }),
          onFailure: (error) => NoteMessage.FailedUndo({ changeId, error })
        })
      )
    )
  )
}

const NoteForm = Schema.Struct({ body: Schema.String, color: NoteColor })
type NoteForm = typeof NoteForm.Type

const NoteModel = Schema.Struct({
  form: NoteForm,
  /** The person typed or picked a colour: later loads no longer replace the form. */
  touched: Schema.Boolean,
  colorChosen: Schema.Boolean,
  /** The open trip (new trip notes). */
  tripId: Schema.NullOr(Schema.String),
  submitted: Schema.Boolean,
  saving: Schema.Boolean,
  error: Schema.NullOr(BackendError),
  toggling: Schema.Boolean,
  doneError: Schema.NullOr(BackendError),
  confirmingDelete: Schema.Boolean,
  deleting: Schema.Boolean,
  deleteError: Schema.NullOr(BackendError),
  restoring: Schema.Boolean,
  restoreError: Schema.NullOr(BackendError),
  undoDone: Schema.Array(Schema.Struct({ changeId: Schema.Number, label: Schema.String })),
  undoErrors: Schema.Array(Schema.Struct({ changeId: Schema.Number, error: BackendError })),
  /** "Ver cambios (n)" opened. Closed at first: the note comes first. */
  showChanges: Schema.Boolean,
  offline: Schema.Boolean
})
type NoteModel = typeof NoteModel.Type

const NoteDef = Html.component({
  name: "NotePage",
  props: Schema.Struct({
    /** Which board: a month's or the shopping trip's. */
    place: Schema.Literals(["month", "trip"]),
    /** The month (month notes only). */
    monthId: Schema.NullOr(Schema.String),
    /** null = a new note. */
    noteId: Schema.NullOr(Schema.String)
  }),
  model: NoteModel,
  message: NoteMessage,
  queries: {
    note: {
      query: GetNote,
      args: ({ props }) => (props.noteId === null ? undefined : { noteId: props.noteId }),
      onChange: (result: AsyncResult.AsyncResult<Note, BackendError>) =>
        AsyncResult.isSuccess(result) ? NoteMessage.LoadedNote({ note: result.value }) : undefined
    },
    history: {
      query: GetNoteHistory,
      args: ({ props }) => (props.noteId === null ? undefined : { noteId: props.noteId })
    },
    // New trip notes: which trip is open.
    trip: {
      query: GetGroceryTrip,
      args: ({ props }) => (props.noteId === null && props.place === "trip" ? {} : undefined),
      onChange: (result: AsyncResult.AsyncResult<{ readonly id: string }, BackendError>) =>
        AsyncResult.isSuccess(result) ? NoteMessage.LoadedTrip({ tripId: result.value.id }) : undefined
    },
    // New notes: the board's lock and the signed-in person's colour.
    board: {
      query: GetNoteBoard,
      args: ({ model, props }) =>
        props.noteId !== null
          ? undefined
          : props.place === "month" && props.monthId !== null
          ? { scope: { kind: "month" as const, monthId: props.monthId } }
          : model.tripId !== null
          ? { scope: { kind: "trip" as const, tripId: model.tripId } }
          : undefined,
      onChange: (result: AsyncResult.AsyncResult<{ readonly defaultColor: NoteColor }, BackendError>) =>
        AsyncResult.isSuccess(result) ? NoteMessage.LoadedDefaultColor({ color: result.value.defaultColor }) : undefined
    }
  }
})

const boardHref = (place: "month" | "trip", monthId: string | null) =>
  place === "month" && monthId !== null ? AppRoute.Month.href({ params: { monthId } }) : AppRoute.Groceries.href()

const boardTitle = (place: "month" | "trip") => (place === "month" ? "Notas del mes" : "Notas de esta compra")

const lockedText = (place: "month" | "trip") =>
  place === "month"
    ? "Mes cerrado: esta nota se puede leer, pero no cambiar. Para cambiarla, reabra el mes."
    : "Compra terminada: sus notas ya no se pueden cambiar."

/** About how many lines the text takes on the editor (about 32 characters a line), at least 7. */
const editorRows = (body: string) =>
  Math.max(7, body.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 32)), 0) + 1)

/** The note-shaped editor: the text on paper of the chosen colour, then the swatches. */
const Editor = NoteDef.fragment((h, model: NoteModel, note: Note | null, readOnly: boolean) => {
  const form = model.form
  const error = model.submitted ? noteBodyError(form.body) : false
  const length = noteBody(form.body).length
  const done = note !== null && note.doneAt !== null
  const busy = model.saving || model.deleting || model.toggling
  return h.form.class("stack").attr("aria-label", note === null ? "Nueva nota" : "Nota").attr("novalidate", "")
    .attr("data-testid", "note-editor").on("submit", NoteMessage.SubmittedForm()).children(
      h.fieldset.class("plain").disabled(readOnly || busy).children(
        h.div.class("note", "note--editor", `note--${form.color}`, done && "is-done").attr("data-testid", "note-paper")
          .attr("data-color", form.color).children(
            h.span.class("note__tape").attr("aria-hidden", "true"),
            done && note !== null &&
              h.span.class("note__stamp").attr("data-testid", "note-stamp").children(
                CheckIcon(h),
                note.doneByName !== null ? `Lista · ${note.doneByName}` : "Lista"
              ),
            // Read only (closed month, finished trip, offline): the note as it is, nothing to edit.
            readOnly
              ? h.p.class("note-editor__read").attr("data-testid", "note-read").children(form.body)
              : h.label.class("visually-hidden").attr("for", "nota-texto").children("Texto de la nota"),
            !readOnly &&
              // Tall enough for the whole text (field-sizing grows it where the browser can).
              h.textarea.class("note-editor__text").id("nota-texto").attr("name", "nota-texto")
                .attr("rows", String(editorRows(form.body)))
                .attr("placeholder", "Escriba la nota…")
                .attr("aria-invalid", error !== false ? "true" : undefined)
                .attr("aria-describedby", error !== false ? "nota-texto-error nota-cuenta" : "nota-cuenta")
                .attr("data-testid", "note-text")
                .value(form.body)
                .on("input", ({ value }) => NoteMessage.UpdatedBody({ value })),
            h.div.class("note__foot", "note-editor__foot").children(
              note !== null
                ? h.span.class("note__who").attr("data-testid", "note-author").children(
                  h.strong.children(note.createdByName ?? "Alguien"),
                  h.span.children(whenShort(note.createdAt))
                )
                : h.span.class("note__who").children(h.span.children("Nota nueva")),
              readOnly
                ? h.span.class("note-editor__count").children(noteColorName(form.color))
                : h.span.class("note-editor__count", length > NOTE_MAX_LENGTH && "is-over").id("nota-cuenta")
                  .attr("data-testid", "note-count").children(`${length}/${NOTE_MAX_LENGTH}`)
            )
          ),
        FieldError(h, "nota-texto-error", error),
        !readOnly && h.div.class("field").attr("role", "group").attr("aria-labelledby", "nota-color-label").children(
          h.span.class("field__label").id("nota-color-label").children("Color"),
          h.div.class("swatches").attr("data-testid", "note-colors").children(
            ...NOTE_COLORS.map((c) =>
              h.button.key(c.key).class("swatch", `note--${c.key}`).attr("type", "button")
                .attr("aria-pressed", form.color === c.key ? "true" : "false")
                .attr("data-testid", `note-color-${c.key}`)
                .on("click", NoteMessage.PickedColor({ color: c.key })).children(
                  h.span.class("swatch__dot").attr("aria-hidden", "true").children(form.color === c.key && CheckIcon(h)),
                  h.span.class("swatch__name").children(c.name)
                )
            )
          )
        )
      ),
      model.error !== null && Alert(h, errorText(model.error)),
      !readOnly &&
        h.button.class("btn btn--primary btn--block").attr("type", "submit").attr("data-testid", "note-save").disabled(busy)
          .children(model.saving ? "Guardando…" : "Guardar")
    )
})

/** "Marcar como lista" / "Reabrir" and "Eliminar nota" (in-page confirmation). */
const Actions = NoteDef.fragment((h, model: NoteModel, note: Note) => {
  const done = note.doneAt !== null
  const busy = model.saving || model.deleting || model.toggling
  return h.div.class("stack stack--tight").children(
    h.button.class("btn btn--outline btn--block").attr("type", "button").attr("data-testid", "note-toggle-done")
      .attr("aria-pressed", done ? "true" : "false").disabled(busy)
      .on("click", NoteMessage.ClickedDone({ done: !done }))
      .children(model.toggling ? "Guardando…" : done ? "Reabrir" : "Marcar como lista"),
    model.doneError !== null && Alert(h, errorText(model.doneError)),
    model.confirmingDelete
      ? h.div.class("confirm").attr("role", "group").attr("aria-labelledby", "confirm-title").attr("data-testid", "confirm-delete")
        .children(
          h.strong.attr("id", "confirm-title").children("¿Eliminar esta nota?"),
          h.span.class("small muted").children("Sale del tablero. Queda en el historial y se puede restaurar."),
          model.deleteError !== null && Alert(h, errorText(model.deleteError)),
          h.div.class("confirm__buttons").children(
            h.button.class("btn btn--outline").attr("type", "button").disabled(model.deleting)
              .on("click", NoteMessage.ClickedCancelDelete()).children("No, volver"),
            h.button.class("btn btn--danger").attr("type", "button").disabled(model.deleting)
              .on("click", NoteMessage.ClickedConfirmDelete()).children(model.deleting ? "Eliminando…" : "Sí, eliminar")
          )
        )
      : h.div.class("form-actions").children(
        h.button.class("btn btn--danger-text").attr("type", "button").disabled(busy)
          .on("click", NoteMessage.ClickedDelete()).children("Eliminar nota"),
        h.span.class("small muted center").children("Si la elimina, queda en el historial y se puede restaurar.")
      )
  )
})

/** Deshacer / Restaurar for one entry of the note's history; none on the note's creation. */
const undoFor = (entry: HistoryEntry, readOnly: boolean) =>
  entry.action === "created" && entry.undoOf === null ? null : undoLabel(entry, readOnly)

/**
 * "Cambios de esta nota": closed behind "Ver cambios (n)" (a button with aria-expanded); open,
 * who did what, each said once, with Deshacer / Restaurar where it makes sense.
 */
const History = NoteDef.fragment((h, model: NoteModel, note: Note, readOnly: boolean) => {
  const history = h.queries.history
  const count = AsyncResult.isSuccess(history) ? history.value.length : 0
  return h.section.class("split note-changes").attr("aria-labelledby", "note-changes-title").attr("data-testid", "note-changes").children(
    h.h2.class("section-title").attr("id", "note-changes-title").children("Cambios de esta nota"),
    count > 0 &&
        h.button.class("btn btn--chip disclosure").attr("type", "button")
          .attr("aria-expanded", model.showChanges ? "true" : "false")
          .attr("aria-controls", "note-changes-list")
          .attr("data-testid", "note-changes-toggle")
          .on("click", NoteMessage.ToggledChanges())
          .children(model.showChanges ? "Ocultar cambios" : `Ver cambios (${count})`),
    AsyncResult.match(history, {
      onInitial: () => Loading(h, "Cargando cambios…"),
      onFailure: () => Alert(h, "No se pudieron cargar los cambios."),
      onSuccess: ({ value }: { readonly value: ReadonlyArray<HistoryEntry> }) =>
        value.length === 0
          ? h.p.class("card muted").attr("data-testid", "note-no-changes").children(
            note.imported
              ? "Viene de las notas de antes (el cuadro de texto): desde entonces, sin cambios."
              : "Sin cambios todavía."
          )
          : !model.showChanges
          ? h.div.attr("id", "note-changes-list").attr("hidden", "")
          : h.div.class("stack stack--tight").attr("id", "note-changes-list").children(
            ChangeList(h, value.map((entry) => {
              const label = undoFor(entry, readOnly)
              const undoneBy = entry.undoneBy === null ? undefined : value.find((e) => e.id === entry.undoneBy)
              const error = model.undoErrors.find((x) => x.changeId === entry.id)?.error ?? null
              const done = model.undoDone.find((x) => x.changeId === entry.id)?.label ?? null
              const target = `nota “${entry.rowName ?? ""}”`
              const { byline, lines } = noteChangeText(entry)
              return {
                key: String(entry.id),
                lines,
                byline,
                note: undoneBy !== undefined
                  ? `${undoneBy.action === "restored" ? "Restaurada" : "Deshecho"} después: ${changeByline(undoneBy)}`
                  : undefined,
                undo: label === null
                  ? (error !== null || done !== null
                    ? { label: "Deshacer" as const, target, onClick: NoteMessage.ClickedUndo({ changeId: entry.id, label: "Deshecho" }), busy: false, done, error: error !== null ? undoErrorText(error) : null }
                    : null)
                  : {
                    label,
                    target,
                    onClick: NoteMessage.ClickedUndo({ changeId: entry.id, label: label === "Restaurar" ? "Restaurada" : "Deshecho" }),
                    busy: h.isRunning(UndoNoteChange, { changeId: entry.id }),
                    done,
                    error: error !== null ? undoErrorText(error) : null
                  }
              }
            })),
            h.props.place === "month" && h.props.monthId !== null &&
              h.a.class("text-link").attr("href", AppRoute.MonthHistory.href({ params: { monthId: h.props.monthId }, search: { filtro: "notas" } }))
                .children("Ver las notas en el Historial")
          )
    })
  )
})

const Existing = NoteDef.fragment((h, model: NoteModel, note: Note) => {
  const readOnly = note.locked || model.offline
  if (note.deletedAt !== null) {
    return h.div.class("stack").children(
      h.section.class("card").attr("data-testid", "note-deleted").children(
        h.span.class("card__title").children("Esta nota fue eliminada."),
        h.span.class("small muted").children(`“${note.body.length > 80 ? `${note.body.slice(0, 79)}…` : note.body}”`),
        model.restoreError !== null && Alert(h, errorText(model.restoreError)),
        !readOnly &&
          h.button.class("btn btn--accent-outline").attr("type", "button").attr("data-testid", "note-restore")
            .disabled(model.restoring).on("click", NoteMessage.ClickedRestore())
            .children(model.restoring ? "Restaurando…" : "Restaurar nota")
      ),
      History(h, model, note, readOnly)
    )
  }
  return h.div.class("stack").children(
    note.locked && ClosedNotice(h, lockedText(h.props.place)),
    Editor(h, model, note, readOnly),
    !readOnly && Actions(h, model, note),
    History(h, model, note, readOnly)
  )
})

const leaveToBoard = (place: "month" | "trip", monthId: string | null) =>
  Leave.make({ to: boardHref(place, monthId) }).pipe(Command.asNoop)

export const NotePageNoDeps = NoteDef.make({
  init: () => ({
    form: { body: "", color: "yellow" as const },
    touched: false,
    colorChosen: false,
    tripId: null,
    submitted: false,
    saving: false,
    error: null,
    toggling: false,
    doneError: null,
    confirmingDelete: false,
    deleting: false,
    deleteError: null,
    restoring: false,
    restoreError: null,
    undoDone: [],
    undoErrors: [],
    showChanges: false,
    offline: false
  }),
  update: {
    LoadedNote: ($, { note }) =>
      $.model.touched || $.model.saving ? $.model : $.evolve({ form: { body: note.body, color: note.color } }),
    LoadedDefaultColor: ($, { color }) => ($.model.colorChosen ? $.model : $.evolve({ form: (f) => ({ ...f, color }) })),
    LoadedTrip: ($, { tripId }) => $.evolve({ tripId }),
    UpdatedBody: ($, { value }) => $.evolve({ touched: true, error: null, form: (f) => ({ ...f, body: value }) }),
    PickedColor: ($, { color }) => $.evolve({ touched: true, colorChosen: true, error: null, form: (f) => ({ ...f, color }) }),
    SubmittedForm: ($) => {
      if ($.model.saving) return $.model
      if (noteBodyError($.model.form.body) !== false) return $.evolve({ submitted: true })
      const scope: NoteScope | null = $.props.place === "month" && $.props.monthId !== null
        ? { kind: "month", monthId: $.props.monthId }
        : $.model.tripId !== null
        ? { kind: "trip", tripId: $.model.tripId }
        : null
      return $.evolve({ submitted: true, saving: true, error: null }).run(
        SaveNote.make({ noteId: $.props.noteId, scope, body: noteBody($.model.form.body), color: $.model.form.color })
      )
    },
    SucceededSave: ($) => $.evolve({ saving: false }).run(leaveToBoard($.props.place, $.props.monthId)),
    // The typed text stays on the note, with the reason.
    FailedSave: ($, { error }) => $.evolve({ saving: false, error }),
    ClickedDone: ($, { done }) =>
      $.model.toggling || $.props.noteId === null
        ? $.model
        : $.evolve({ toggling: true, doneError: null }).run(SetNoteDone.make({ noteId: $.props.noteId, done })),
    SucceededDone: ($) => $.evolve({ toggling: false }),
    FailedDone: ($, { error }) => $.evolve({ toggling: false, doneError: error }),
    ClickedDelete: ($) => $.evolve({ confirmingDelete: true, deleteError: null }),
    ClickedCancelDelete: ($) => $.evolve({ confirmingDelete: false, deleteError: null }),
    ClickedConfirmDelete: ($) =>
      $.model.deleting || $.props.noteId === null
        ? $.model
        : $.evolve({ deleting: true, deleteError: null }).run(DeleteNote.make({ noteId: $.props.noteId })),
    SucceededDelete: ($) => $.evolve({ deleting: false }).run(leaveToBoard($.props.place, $.props.monthId)),
    FailedDelete: ($, { error }) => $.evolve({ deleting: false, deleteError: error }),
    ClickedRestore: ($) =>
      $.model.restoring || $.props.noteId === null
        ? $.model
        : $.evolve({ restoring: true, restoreError: null }).run(RestoreNote.make({ noteId: $.props.noteId })),
    SucceededRestore: ($) => $.evolve({ restoring: false, touched: false }),
    FailedRestore: ($, { error }) => $.evolve({ restoring: false, restoreError: error }),
    ToggledChanges: ($) => $.evolve({ showChanges: !$.model.showChanges }),
    ClickedUndo: ($, { changeId, label }) =>
      $.evolve({ undoErrors: (xs) => xs.filter((x) => x.changeId !== changeId) }).run(UndoNoteChange.make({ changeId, label })),
    // The note shows the values from before: reload it from the database.
    SucceededUndo: ($, { changeId, label }) => $.evolve({ undoDone: (xs) => [...xs, { changeId, label }], touched: false }),
    FailedUndo: ($, { changeId, error }) => $.evolve({ undoErrors: (xs) => [...xs, { changeId, error }] }),
    ChangedConnection: ($, { online }) => $.evolve({ offline: !online })
  },
  subscriptions: () => [
    Subscription.make(
      "connection",
      Stream.unwrap(Backend.useSync((backend) => backend.connection)).pipe(
        Stream.map((c) => NoteMessage.ChangedConnection({ online: c.online }))
      )
    )
  ],
  head: ({ props }) => [Head.title(props.noteId === null ? "Nueva nota" : "Nota")],
  view: (h, model) => {
    const back = boardHref(h.props.place, h.props.monthId)
    const title = h.props.noteId === null ? "Nueva nota" : "Nota"
    const failure = (result: AsyncResult.AsyncResult<unknown, BackendError>) =>
      AsyncResult.isFailure(result) ? result.cause.reasons.find((r) => r._tag === "Fail")?.error : undefined
    return Page(h, title).children(
      PageHeader(h, { title, eyebrow: boardTitle(h.props.place) }).children(
        TextLink(h, back).children(h.props.noteId === null ? "Cancelar" : "Volver")
      ),
      h.props.noteId !== null
        ? AsyncResult.match(h.queries.note, {
          onInitial: () => Loading(h),
          onFailure: () => {
            const error = failure(h.queries.note)
            return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar la nota.")
          },
          onSuccess: ({ value }) => Existing(h, model, value)
        })
        : AsyncResult.match(h.queries.board, {
          onInitial: () => {
            const error = failure(h.queries.trip)
            return error !== undefined ? Alert(h, errorText(error)) : Loading(h)
          },
          onFailure: () => {
            const error = failure(h.queries.board)
            return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar el tablero.")
          },
          onSuccess: ({ value }) =>
            h.div.class("stack").children(
              value.locked && ClosedNotice(h, lockedText(h.props.place)),
              Editor(h, model, null, value.locked || model.offline),
              !value.locked && !model.offline &&
                h.p.class("small muted center").children(
                  `Empieza en ${noteColorName(value.defaultColor).toLowerCase()}, el color de sus notas. Se puede cambiar.`
                )
            )
        })
    )
  }
})

export const NotePage = NotePageNoDeps.pipe(
  Component.provide([
    Leave.layer,
    GetNote.layer,
    GetNoteHistory.layer,
    GetNoteBoard.layer,
    GetGroceryTrip.layer,
    SaveNote.layer,
    SetNoteDone.layer,
    DeleteNote.layer,
    RestoreNote.layer,
    UndoNoteChange.layer
  ])
)
