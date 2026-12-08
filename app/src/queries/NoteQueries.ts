// Read queries for notes. Like every budget read they refresh on BudgetKeys: both backends
// invalidate after every write and when the other person changes something.
import { Backend } from "#backend/Backend"
import { BackendError, BudgetKeys, HistoryEntry } from "#domain/Budget"
import { Note, NoteBoard, NoteScope } from "#domain/Notes"
import { Query } from "@effect/ui"
import { Schema } from "effect"

const STALE_TIME = "30 seconds"

/** A month's or a trip's board (notes not deleted, newest first, with counts). */
export class GetNoteBoard extends Query.Service<GetNoteBoard>()("notes/GetNoteBoard", {
  args: { scope: NoteScope },
  success: NoteBoard,
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => ({ scope }) => backend.getNoteBoard(scope)))
}

/** One note, deleted or not. */
export class GetNote extends Query.Service<GetNote>()("notes/GetNote", {
  args: { noteId: Schema.String },
  success: Note,
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => ({ noteId }) => backend.getNote(noteId)))
}

/** "Cambios de esta nota", newest first. */
export class GetNoteHistory extends Query.Service<GetNoteHistory>()("notes/GetNoteHistory", {
  args: { noteId: Schema.String },
  success: Schema.Array(HistoryEntry),
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => ({ noteId }) => backend.getNoteHistory(noteId)))
}
