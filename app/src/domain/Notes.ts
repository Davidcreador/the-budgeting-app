// Notes ("notas"): individual paper notes on a month (Mes) or on a shopping trip (Súper).
// Domain types shared by both backends and the UI. Counts and the locked state come from the
// database (note_board_info, note_list); nothing is counted or filtered here.
import { Schema } from "effect"

/** At most this many characters per note (database CHECK notes_body_length). */
export const NOTE_MAX_LENGTH = 500

export const NoteColor = Schema.Literals(["yellow", "blue", "green", "pink", "peach"])
export type NoteColor = typeof NoteColor.Type

/** The colours in swatch order, with the name each swatch button says. */
export const NOTE_COLORS: ReadonlyArray<{ readonly key: NoteColor; readonly name: string }> = [
  { key: "yellow", name: "Amarillo" },
  { key: "blue", name: "Celeste" },
  { key: "green", name: "Verde" },
  { key: "pink", name: "Rosado" },
  { key: "peach", name: "Durazno" }
]

export const noteColorName = (color: string): string => NOTE_COLORS.find((c) => c.key === color)?.name ?? color

export const toNoteColor = (v: unknown): NoteColor =>
  NOTE_COLORS.some((c) => c.key === v) ? (v as NoteColor) : "yellow"

/** Where a note lives: a month's board or a shopping trip's board. */
export const NoteScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("month"), monthId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("trip"), tripId: Schema.String })
])
export type NoteScope = typeof NoteScope.Type

export const monthScope = (monthId: string): NoteScope => ({ kind: "month", monthId })
export const tripScope = (tripId: string): NoteScope => ({ kind: "trip", tripId })
export const scopeKey = (scope: NoteScope): string => (scope.kind === "month" ? `month:${scope.monthId}` : `trip:${scope.tripId}`)

/** One note (note_list). Deleted notes are only read by id (the editor offers "Restaurar"). */
export const Note = Schema.Struct({
  id: Schema.String,
  monthId: Schema.NullOr(Schema.String),
  tripId: Schema.NullOr(Schema.String),
  body: Schema.String,
  color: NoteColor,
  /** "Lista" since then; null = still open. */
  doneAt: Schema.NullOr(Schema.String),
  /** Who marked it "lista" (from its history). */
  doneByName: Schema.NullOr(Schema.String),
  sortOrder: Schema.Number,
  deletedAt: Schema.NullOr(Schema.String),
  /** Made from an old "Notas" text box by the migration. */
  imported: Schema.Boolean,
  createdBy: Schema.NullOr(Schema.String),
  createdByName: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedByName: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
  /** Its month is closed or its trip finished: read only. */
  locked: Schema.Boolean,
  /**
   * On its board, behind "Ver listas (n)": a "lista" note on a board with more than two of them
   * (month_notes / trip_notes decide; false when the note is read on its own).
   */
  folded: Schema.Boolean
})
export type Note = typeof Note.Type

/**
 * A board: its notes (not deleted; open ones first, newest first, then the "lista" ones, the last
 * one done first: the database's order) and what the database says around them.
 */
export const NoteBoard = Schema.Struct({
  notes: Schema.Array(Note),
  openCount: Schema.Number,
  doneCount: Schema.Number,
  deletedCount: Schema.Number,
  locked: Schema.Boolean,
  /** The colour a new note of the signed-in person starts with. */
  defaultColor: NoteColor
})
export type NoteBoard = typeof NoteBoard.Type

export const NoteInput = Schema.Struct({
  body: Schema.String,
  color: NoteColor
})
export type NoteInput = typeof NoteInput.Type

/**
 * How a done note is called: "lista" on a month's board; "hecha" on a shopping list's, where
 * "lista" already means the list. One, several, and as a button.
 */
export const doneWords = (kind: NoteScope["kind"]): readonly [string, string, string] =>
  kind === "month" ? ["lista", "listas", "Lista"] : ["hecha", "hechas", "Hecha"]

/** The stamp of a done note: "Lista · Pau". */
export const doneStamp = (note: Note): string => {
  const word = doneWords(note.tripId !== null ? "trip" : "month")[2]
  return note.doneByName !== null ? `${word} · ${note.doneByName}` : word
}

/** The text as it will be saved (the database trims it the same way). */
export const noteBody = (text: string): string => text.trim()

/** Client-side check before sending: empty or too long. */
export const noteBodyError = (text: string): string | false => {
  const body = noteBody(text)
  if (body === "") return "Escriba algo en la nota."
  if (body.length > NOTE_MAX_LENGTH) return `Máximo ${NOTE_MAX_LENGTH} caracteres (tiene ${body.length}).`
  return false
}

/** A note long enough that its card is clamped: the card says "ver más". */
export const isLongNote = (body: string): boolean => body.length > 160 || body.split("\n").length > 6
