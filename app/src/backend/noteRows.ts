// Row mapping for notes (note_list, month_notes, trip_notes, note_board_info): the same JSON
// shape from PostgREST and from to_jsonb, so both backends share it.
import { type Note, type NoteBoard, type NoteInput, noteBody, toNoteColor } from "#domain/Notes"
import type { Row } from "./rows.ts"

const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v))
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v))
const num = (v: unknown): number => Number(v ?? 0)

export const toNote = (r: Row): Note => ({
  id: str(r.id),
  monthId: strOrNull(r.month_id),
  tripId: strOrNull(r.grocery_trip_id),
  body: str(r.body),
  color: toNoteColor(r.color),
  doneAt: strOrNull(r.done_at),
  doneByName: strOrNull(r.done_by_name),
  sortOrder: num(r.sort_order),
  deletedAt: strOrNull(r.deleted_at),
  imported: r.imported_from !== null && r.imported_from !== undefined,
  createdBy: strOrNull(r.created_by),
  createdByName: strOrNull(r.created_by_name),
  createdAt: str(r.created_at),
  updatedByName: strOrNull(r.updated_by_name),
  updatedAt: str(r.updated_at),
  locked: r.locked === true,
  folded: r.folded === true
})

/** The board: the notes from month_notes / trip_notes and the one row of note_board_info. */
export const toNoteBoard = (notes: ReadonlyArray<Row>, info: Row | undefined): NoteBoard => ({
  notes: notes.map(toNote),
  openCount: num(info?.open_count),
  doneCount: num(info?.done_count),
  deletedCount: num(info?.deleted_count),
  locked: info?.locked === true,
  defaultColor: toNoteColor(info?.default_color)
})

/** Columns of a note as typed (text trimmed). */
export const noteColumns = (input: NoteInput): { body: string; color: string } => ({
  body: noteBody(input.body),
  color: input.color
})

/** Only what differs from the note as it is now, so history shows real changes. */
export const noteEditColumns = (current: Note, input: NoteInput): Record<string, unknown> => {
  const next = noteColumns(input)
  const columns: Record<string, unknown> = {}
  if (next.body !== current.body) columns.body = next.body
  if (next.color !== current.color) columns.color = next.color
  return columns
}
